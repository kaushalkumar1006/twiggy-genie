import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        cream: "#f6f5ed",
        ink: "#14291f",
        ember: "#a63e24",
        "ember-dark": "#7f2b15",
        sage: "#42664f",
        "line-soft": "#ece7df",
      },
      boxShadow: {
        card: "0 18px 55px rgba(58, 45, 34, .08)",
      },
      fontFamily: {
        serif: ["Georgia", "serif"],
        sans: ["Segoe UI", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
