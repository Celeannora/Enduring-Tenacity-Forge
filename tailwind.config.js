/** @type {import('tailwindcss').Config} */
// Glimmer brand tokens. Every color reads an RGB channel variable defined once in
// src/index.css, so opacity modifiers (bg-gold/20) keep working.
const token = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        abyss: { DEFAULT: token("abyss"), 2: token("abyss-2") },
        "surface-1": token("surface-1"),
        "surface-2": token("surface-2"),
        "surface-3": token("surface-3"),
        line: { DEFAULT: token("line"), strong: token("line-strong") },
        ink: { DEFAULT: token("ink"), muted: token("ink-muted"), subtle: token("ink-subtle") },
        "on-accent": token("on-accent"),
        gold: { DEFAULT: token("gold"), light: token("gold-light"), highlight: token("gold-highlight") },
        ember: { DEFAULT: token("ember"), ink: token("ember-ink") },
        rose: token("rose"),
        flame: { DEFAULT: token("flame"), light: token("flame-light"), deep: token("flame-deep") },
        parchment: { DEFAULT: token("parchment"), 2: token("parchment-2") },
        danger: { DEFAULT: token("danger"), ink: token("danger-ink") },
        mana: {
          w: token("mana-w"), u: token("mana-u"), b: token("mana-b"),
          r: token("mana-r"), g: token("mana-g"), c: token("mana-c"),
        },
      },
      fontFamily: {
        body: ["Inter", "system-ui", "sans-serif"],
        sans: ["Inter", "system-ui", "sans-serif"],
        display: ["Cinzel", "Georgia", "serif"],
      },
      boxShadow: {
        glimmer: "0 0 0 1px rgb(var(--c-gold) / 0.55), 0 0 18px rgb(var(--c-gold) / 0.28)",
      },
    },
  },
  plugins: [],
};
