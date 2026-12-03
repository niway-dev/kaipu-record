/**
 * Only here for StyleX: the plugin scans these files for stylex.create calls
 * and writes the generated atomic CSS where a stylesheet says `@stylex;`
 * (src/stylex.css). Tailwind v4 does NOT run through this config — its Vite
 * plugin owns its own pipeline — so the two systems coexist without touching.
 */
module.exports = {
  plugins: {
    "@stylexjs/postcss-plugin": {
      // Only where stylex.create lives. The plugin parses these with its own
      // Babel (no TS config of ours), so a broad glob chokes on generated TS
      // like routeTree.gen.ts — and scanning the world is wasted work anyway.
      include: [
        "../../packages/ui/src/**/*.{ts,tsx}",
        "src/components/dashboard/**/*.{ts,tsx}",
        "src/components/account/**/*.{ts,tsx}",
        "../../packages/tokens/stylex/*.stylex.ts",
        "src/routes/dev/**/*.{ts,tsx}",
        "src/components/roadmap/**/*.{ts,tsx}",
        "src/components/auth/**/*.{ts,tsx}",
        "src/components/desktop-auth/**/*.{ts,tsx}",
        "src/components/legal/**/*.{ts,tsx}",
        "src/components/loader.tsx",
        "src/routes/__root.tsx",
        "src/components/app-toaster.tsx",
        "src/components/landing/**/*.{ts,tsx}",
        "src/components/theme-toggle.tsx",
        "src/components/locale-switcher.tsx",
      ],
    },
  },
};
