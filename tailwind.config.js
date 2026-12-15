/** @type {import('tailwindcss').Config} */

// The Nocturne tokens (src/styles/nocturne.css) are the single source of
// truth; this only gives them utility-class names, so `bg-nc-panel`,
// `text-nc-muted`, `rounded-nc-md` or `duration-nc` resolve to the same
// variables the `.nc-*` component classes use.
const token = (name) => `var(--nc-${name})`;
const alpha = (name) => `rgb(var(--nc-${name}-rgb) / <alpha-value>)`;

module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        nc: {
          bg: token('bg'),
          'bg-deep': token('bg-deep'),
          panel: token('panel'),
          'panel-2': token('panel-2'),
          sunken: token('sunken'),
          elev: token('elev'),
          text: token('text'),
          'text-soft': token('text-soft'),
          muted: token('muted'),
          mut: token('mut'),
          dim: token('dim'),
          faint: token('faint'),
          line: token('line'),
          'line-strong': token('line-strong'),
          // These three take an opacity modifier: `bg-nc-accent/10`.
          accent: alpha('accent'),
          danger: alpha('danger'),
          ink: alpha('ink'),
          'accent-text': token('accent-text'),
          ok: token('ok'),
          warn: token('warn'),
          fresh: token('fresh'),
        },
      },
      fontFamily: {
        sans: token('font'),
        mono: token('mono'),
      },
      fontSize: {
        'nc-2xs': token('fs-2xs'),
        'nc-xs': token('fs-xs'),
        'nc-sm': token('fs-sm'),
        'nc-md': token('fs-md'),
        'nc-lg': token('fs-lg'),
        'nc-xl': token('fs-xl'),
        'nc-2xl': token('fs-2xl'),
        'nc-3xl': token('fs-3xl'),
      },
      borderRadius: {
        'nc-sm': token('r-sm'),
        nc: token('r'),
        'nc-md': token('r-md'),
        'nc-lg': token('r-lg'),
        'nc-xl': token('r-xl'),
      },
      boxShadow: {
        'nc-sm': token('shadow-sm'),
        'nc-md': token('shadow-md'),
        'nc-lg': token('shadow-lg'),
        'nc-focus': token('focus-ring'),
      },
      transitionDuration: {
        'nc-fast': token('dur-fast'),
        nc: token('dur'),
        'nc-slow': token('dur-slow'),
      },
      transitionTimingFunction: {
        'nc-out': token('ease-out'),
        'nc-in-out': token('ease-in-out'),
      },
      animation: {
        'pulse': 'pulse 1.5s ease-in-out infinite',
      }
    },
  },
  plugins: [],
}
