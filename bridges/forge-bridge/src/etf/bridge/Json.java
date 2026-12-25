package etf.bridge;

import java.util.List;
import java.util.Map;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

/** Small helpers over Gson with strict, bounded field access. */
final class Json {
    static final Gson GSON = new GsonBuilder().disableHtmlEscaping().serializeNulls().create();

    private Json() {}

    static final class BadRequest extends RuntimeException {
        BadRequest(String message) { super(message); }
    }

    static JsonObject parseObject(String body) {
        try {
            JsonElement e = JsonParser.parseString(body);
            if (!e.isJsonObject()) throw new BadRequest("body must be a JSON object");
            return e.getAsJsonObject();
        } catch (BadRequest b) {
            throw b;
        } catch (RuntimeException ex) {
            throw new BadRequest("body is not valid JSON");
        }
    }

    static JsonObject obj(JsonObject o, String key) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonObject()) throw new BadRequest(key + " must be an object");
        return e.getAsJsonObject();
    }

    static JsonArray arr(JsonObject o, String key, int max) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonArray()) throw new BadRequest(key + " must be an array");
        JsonArray a = e.getAsJsonArray();
        if (a.size() > max) throw new BadRequest(key + " has too many entries");
        return a;
    }

    static String str(JsonObject o, String key, int min, int max) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isString()) throw new BadRequest(key + " must be a string");
        String s = e.getAsString();
        if (s.length() < min || s.length() > max) throw new BadRequest(key + " length must be " + min + ".." + max);
        return s;
    }

    static String optStr(JsonObject o, String key, int max, String fallback) {
        return o.has(key) && !o.get(key).isJsonNull() ? str(o, key, 1, max) : fallback;
    }

    static long integer(JsonObject o, String key, long min, long max) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonPrimitive() || !e.getAsJsonPrimitive().isNumber()) throw new BadRequest(key + " must be an integer");
        double d = e.getAsDouble();
        if (d != Math.rint(d) || d < min || d > max) throw new BadRequest(key + " must be an integer in " + min + ".." + max);
        return (long) d;
    }

    static long optInteger(JsonObject o, String key, long min, long max, long fallback) {
        return o.has(key) && !o.get(key).isJsonNull() ? integer(o, key, min, max) : fallback;
    }

    static boolean optBool(JsonObject o, String key, boolean fallback) {
        JsonElement e = o.get(key);
        if (e == null || e.isJsonNull()) return fallback;
        if (!e.isJsonPrimitive() || !e.getAsJsonPrimitive().isBoolean()) throw new BadRequest(key + " must be true or false");
        return e.getAsBoolean();
    }

    static String write(Object value) {
        return GSON.toJson(value);
    }

    static Map<String, Object> error(String code, String message) {
        return Map.of("error", Map.of("code", code, "message", message));
    }

    static List<Object> list(Object... items) { return List.of(items); }
}
