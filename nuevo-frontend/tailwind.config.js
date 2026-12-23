/** @type {import('tailwindcss').Config} */
// Marca de teamworkz.co: violeta, marino y amarillo. Verde, ámbar y rojo
// se reservan para estados (hecho, aviso, error).
const system = ['Verdana', 'Arial', 'Helvetica', 'system-ui', 'sans-serif'];

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Escala del violeta de marca. 600 es el violeta de la web
        // (6,6:1 sobre blanco); 950 es el marino.
        brand: {
          50: '#f4f3ff', 100: '#ece9fd', 200: '#ddd6ff', 300: '#c4b8ff',
          400: '#a394f7', 500: '#6a52ea', 600: '#5137e4', 700: '#3a24b8',
          800: '#2f1d96', 900: '#241a6b', 950: '#1c2340',
        },
        teamworkz: {
          violet: '#5137e4',
          'violet-dark': '#3a24b8',
          navy: '#1c2340',
          yellow: '#f2d680', // solo con texto marino encima
        },
      },
      fontFamily: {
        sans: ['Atkinson Hyperlegible', ...system],
        heading: ['Epilogue', 'Atkinson Hyperlegible', ...system],
      },
      fontSize: {
        xs: ['0.75rem', { lineHeight: '1.2rem' }],
        sm: ['0.875rem', { lineHeight: '1.4rem' }],
        base: ['1rem', { lineHeight: '1.6rem' }],
        lg: ['1.125rem', { lineHeight: '1.8rem' }],
        xl: ['1.25rem', { lineHeight: '2rem' }],
        '2xl': ['1.5rem', { lineHeight: '2.2rem' }],
      },
    },
  },
  plugins: [],
};
