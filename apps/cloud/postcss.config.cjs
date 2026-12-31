/**
 * Only here for StyleX: the plugin scans these files for stylex.create calls and writes the
 * generated atomic CSS where a stylesheet says `@stylex;` (src/stylex.css).
 */
module.exports = {
  plugins: {
    "@stylexjs/postcss-plugin": {
      // Only where stylex.create lives: the plugin parses these with its own Babel.
      include: ["src/components/**/*.{ts,tsx}"],
    },
  },
};
