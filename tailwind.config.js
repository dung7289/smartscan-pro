/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        brand: {
          primary: '#1E293B',
          accent: '#2563EB',
          emerald: '#10B981',
          bg: '#F8FAFC',
        },
      },
    },
  },
  plugins: [],
};
