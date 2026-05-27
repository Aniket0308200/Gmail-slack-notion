/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        bg: {
          primary: '#0f0f0f',
          secondary: '#1a1a1a',
          tertiary: '#1e1e1e',
          card: '#252525',
        },
        accent: {
          purple: '#6c63ff',
          purpleHover: '#5a52e0',
          green: '#22c55e',
          red: '#ef4444',
          yellow: '#eab308',
        },
        text: {
          primary: '#e8e8e8',
          secondary: '#a0a0a0',
          muted: '#6b7280',
        },
        border: {
          DEFAULT: '#2a2a2a',
          focus: '#6c63ff',
        },
      },
      fontFamily: {
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
    },
  },
  plugins: [],
}
