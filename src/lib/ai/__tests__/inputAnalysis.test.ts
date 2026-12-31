import {afterEach,expect,it,vi} from 'vitest';
import {analyzeInputCards,clearInputAnalysisCache,getInputAnalysisKey} from '../inputAnalysis';
import {request,blueprint} from './inputAnalysis.fixtures';
import {normalizeInputBlueprintResponse} from '../inputAnalysisSchema';
import type {AIProvider} from '../provider';
afterEach(()=>{clearInputAnalysisCache();vi.useRealTimers();});
const provider=()=>({id:'test',label:'test',isReady:vi.fn(async()=>true),generate:vi.fn(async()=>JSON.stringify(blueprint()))}) satisfies AIProvider;
it('expires cached advice and invalidates on a new dataset version',async()=>{
 vi.useFakeTimers();vi.setSystemTime(1000000);const p=provider();await analyzeInputCards(request(),p);
 vi.setSystemTime(2000000);expect((await analyzeInputCards(request(),p)).fromCache).toBe(false);
 const r=request();r.datasetVersion='new';await analyzeInputCards(r,p);expect(p.generate).toHaveBeenCalledTimes(3);
});
it('cancels availability checks before any inference',async()=>{
 const p=provider(),ctl=new AbortController();p.isReady.mockImplementation(()=>new Promise(()=>{}));
 const pending=analyzeInputCards(request(),p,{signal:ctl.signal});ctl.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(p.generate).not.toHaveBeenCalled();
});
it('streams model output and reports live progress while validating the blueprint', async () => {
 const chunks: string[] = [];
 const statuses: string[] = [];
 const raw = JSON.stringify(blueprint());
 const p: AIProvider = {
  id: 'streaming', label: 'Streaming test', isReady: vi.fn(async () => true), generate: vi.fn(async () => { throw new Error('non-streaming path used'); }),
  generateStream: vi.fn(async (_req, onToken) => { onToken(raw.slice(0, 25)); onToken(raw.slice(25)); return raw; }),
 };
 const result = await analyzeInputCards(request(), p, { onProgress: event => event.type === 'token' ? chunks.push(event.text) : statuses.push(event.message) });
 expect(result.blueprint.title).toBe('Angels');
 expect(p.generate).not.toHaveBeenCalled();
 expect(p.generateStream).toHaveBeenCalledOnce();
 expect(chunks.join('')).toBe(raw);
 expect(statuses).toContain('Checking Streaming test availability…');
 expect(statuses).toContain('Response received. Validating blueprint…');
 expect(statuses).toContain('Blueprint validated successfully.');
});
it('sends independent full facts, returns advice and caches defensive copies',async()=>{
 const p=provider(),r=request();const a=await analyzeInputCards(r,p,{modelKey:'test/model1'});expect(p.generate).toHaveBeenCalledTimes(1);
 const sent=p.generate.mock.calls[0] as unknown as [{messages:{content:string}[]}];expect(sent[0].messages.map(m=>m.content).join(' ')).toContain('Flying');
 expect((sent[0] as unknown as {retry:{maxAttempts:number}}).retry.maxAttempts).toBe(1);
 a.blueprint.title='mutated';const b=await analyzeInputCards(r,p,{modelKey:'test/model1'});expect(b.fromCache).toBe(true);expect(b.blueprint.title).toBe('Angels');expect(p.generate).toHaveBeenCalledTimes(1);
 expect(a.requestKey).toBe(getInputAnalysisKey(r,'test/model1'));
});
it('ignores exact echoed request context without spending a repair call',async()=>{
 const p=provider();p.generate.mockResolvedValueOnce(JSON.stringify({...blueprint(),format:'standard',targetMainboardSize:60,allowedColors:['W']}));
 const result=await analyzeInputCards(request(),p);
 expect(result.blueprint).not.toHaveProperty('format');expect(result.blueprint).not.toHaveProperty('targetMainboardSize');expect(result.blueprint).not.toHaveProperty('allowedColors');
 expect(p.generate).toHaveBeenCalledTimes(1);
});
it('discards model-added fields at every schema level without spending a repair call',async()=>{
 const p=provider(),response={...blueprint(),manaAndTiming:'extra analysis'};
 (response.inputs[0] as unknown as Record<string,unknown>).manaAndTiming='extra row field';
 p.generate.mockResolvedValueOnce(JSON.stringify(response));
 const result=await analyzeInputCards(request(),p);
 expect(result.blueprint).not.toHaveProperty('manaAndTiming');expect(result.blueprint.inputs[0]).not.toHaveProperty('manaAndTiming');
 expect(p.generate).toHaveBeenCalledTimes(1);
});
it('fills app-owned version and empty-list omissions but rejects an explicit mismatch',async()=>{
 const p=provider(),input={...blueprint().inputs[0]},response={...blueprint(),inputs:[input],interactions:[{oracleIds:['oracle-a'],explanation:'Shared lifegain support.'}]};
 delete (response as Partial<typeof response>).schemaVersion;
 delete (response as Partial<typeof response>).alternatives;
 delete (input as Partial<typeof input>).role;delete (input as Partial<typeof input>).rationale;delete (input as Partial<typeof input>).support;
 p.generate.mockResolvedValueOnce(JSON.stringify(response));
 const normalized=(await analyzeInputCards(request(),p)).blueprint;
 expect(normalized.schemaVersion).toBe(1);expect(normalized.alternatives).toEqual([]);expect(normalized.interactions[0].conditions).toEqual([]);
 expect(normalized.inputs[0].role).toBe('Unspecified');expect(normalized.inputs[0].rationale).toBe('No rationale provided.');expect(normalized.inputs[0].support).toEqual([]);
 expect(p.generate).toHaveBeenCalledTimes(1);
 clearInputAnalysisCache();
 const mismatch=provider();mismatch.generate.mockResolvedValue(JSON.stringify({...blueprint(),schemaVersion:2}));
 await expect(analyzeInputCards(request(),mismatch)).rejects.toThrow(/unsupported schema version/);
 expect(mismatch.generate).toHaveBeenCalledTimes(2);
});
it('recovers a strategy emitted as an object, array or number without spending a repair call',async()=>{
 const cases: [unknown, string][] = [
  [{ summary: 'Build a lifegain shell.', winCondition: 'Outvalue with angels.' }, 'Build a lifegain shell.; Outvalue with angels.'],
  [['Open fast.', 'Outvalue late.'], 'Open fast.; Outvalue late.'],
  [42, '42'],
 ];
 for (const [strategy, expected] of cases) {
  const p = provider();
  p.generate.mockResolvedValueOnce(JSON.stringify({ ...blueprint(), strategy }));
  const result = await analyzeInputCards(request(), p);
  expect(result.blueprint.strategy).toBe(expected);
  expect(p.generate).toHaveBeenCalledTimes(1);
  clearInputAnalysisCache();
 }
});
it('normalizes numeric-string targets and lone string-array values',()=>{
 const normalized = normalizeInputBlueprintResponse({ ...blueprint(), landCountTarget: '24', curveTargets: { '0': '0', '1': '4', '2': '8', '3': '10', '4': '8', '5': '4', '6+': '2' }, uncertainties: 'Needs testing.', inputs: [{ ...blueprint().inputs[0], support: 'Life gain' }] }) as ReturnType<typeof blueprint>;
 expect(normalized.landCountTarget).toBe(24);
 expect(normalized.curveTargets['1']).toBe(4);
 expect(normalized.uncertainties).toEqual(['Needs testing.']);
 expect(normalized.inputs[0].support).toEqual(['Life gain']);
});
it('still rejects a strategy that is not recoverable text after one correction',async()=>{
 const p = provider();
 // An empty object carries no recoverable text, so it must still fail validation.
 p.generate.mockResolvedValue(JSON.stringify({ ...blueprint(), strategy: {} }));
 await expect(analyzeInputCards(request(), p)).rejects.toThrow(/expected string/);
 expect(p.generate).toHaveBeenCalledTimes(2);
});
it('constrains card references to supplied IDs and repairs a name used as an ID', async () => {
 const p=provider();
 const invalid={...blueprint(),inputs:[{...blueprint().inputs[0],oracleId:'Angel'}]};
 p.generate.mockResolvedValueOnce(JSON.stringify(invalid)).mockResolvedValueOnce(JSON.stringify(blueprint()));
 const result=await analyzeInputCards(request(),p);
 expect(result.blueprint.inputs[0].oracleId).toBe('oracle-a');
 expect(p.generate).toHaveBeenCalledTimes(2);
 const calls=p.generate.mock.calls as unknown as Array<[{jsonSchema:{schema:{properties:{inputs:{items:{properties:{oracleId:{enum:string[]}}}},interactions:{items:{properties:{oracleIds:{items:{enum:string[]}}}}}}}},messages:{role:string;content:string}[]}]>;
 expect(calls[0][0].jsonSchema.schema.properties.inputs.items.properties.oracleId.enum).toEqual(['oracle-a']);
 expect(calls[0][0].jsonSchema.schema.properties.interactions.items.properties.oracleIds.items.enum).toEqual(['oracle-a']);
 expect(calls[1][0].messages.at(-1)?.content).toContain('copy an exact opaque ID');
});

it('repairs a malformed response once and no more',async()=>{
 const p=provider();p.generate.mockResolvedValueOnce('{}').mockResolvedValueOnce(JSON.stringify(blueprint()));expect((await analyzeInputCards(request(),p)).blueprint.title).toBe('Angels');expect(p.generate).toHaveBeenCalledTimes(2);
 clearInputAnalysisCache();p.generate.mockResolvedValue('{}');await expect(analyzeInputCards(request(),p)).rejects.toThrow();expect(p.generate).toHaveBeenCalledTimes(4);
});
it('retries truncated JSON with a larger output budget and an explicit compact repair request',async()=>{
 const p=provider();p.generate.mockResolvedValueOnce('{"title":"incomplete').mockResolvedValueOnce(JSON.stringify(blueprint()));
 expect((await analyzeInputCards(request(),p)).blueprint.title).toBe('Angels');
 const calls=p.generate.mock.calls as unknown as Array<[{maxTokens:number;messages:{role:string;content:string}[]}]>;
 expect(calls[0][0].maxTokens).toBeGreaterThanOrEqual(8000);
 expect(calls[1][0].maxTokens).toBe(calls[0][0].maxTokens+4000);
 expect(calls[1][0].messages.at(-1)?.content).toContain('could not be parsed');
 expect(calls[1][0].messages.at(-1)?.content).toContain('close every string, array, and object');
});
it('rejects constrained inputs before spending a provider call',async()=>{
 const r=request(),p=provider();r.inputs[0].card.legalityStandard='banned';await expect(analyzeInputCards(r,p)).rejects.toThrow(/legal/);expect(p.generate).not.toHaveBeenCalled();
});
it('aborts an uncooperative pending provider and does not cache late output',async()=>{
 const p=provider(),ctl=new AbortController();let resolve!:(s:string)=>void;p.generate.mockImplementation(()=>new Promise(r=>{resolve=r;}));
 const pending=analyzeInputCards(request(),p,{signal:ctl.signal});await vi.waitFor(()=>expect(p.generate).toHaveBeenCalledTimes(1));ctl.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});resolve(JSON.stringify(blueprint()));
 p.generate.mockResolvedValue(JSON.stringify(blueprint()));expect((await analyzeInputCards(request(),p)).fromCache).toBe(false);
});
it('keys actual rules, faces, locks, data and model; caller mutation cannot rebind an inflight result',async()=>{
 const r=request(),key=getInputAnalysisKey(r,'m');r.inputs[0].card.oracleText='Changed';expect(getInputAnalysisKey(r,'m')).not.toBe(key);expect(getInputAnalysisKey(request(),'other')).not.toBe(key);
 const p=provider();let resolve!:(s:string)=>void;p.generate.mockImplementation(()=>new Promise(r=>{resolve=r;}));const snapshot=request();const pending=analyzeInputCards(snapshot,p);await vi.waitFor(()=>expect(p.generate).toHaveBeenCalled());snapshot.inputs[0].quantity=3;resolve(JSON.stringify(blueprint()));expect((await pending).blueprint.inputs[0].recommendedQuantity).toBe(2);
});
