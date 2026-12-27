import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        cream: "#fbf8f2",
        ink: "#25211f",
        ember: "#e76d3b",
        "ember-dark": "#b74c27",
        sage: "#68836f",
        "line-soft": "#ece7df",
      },
      boxShadow: {
        card: "0 18px 55px rgba(58, 45, 34, .08)",
      },
      fontFamily: {
        sans: ["Arial", "Helvetica", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
