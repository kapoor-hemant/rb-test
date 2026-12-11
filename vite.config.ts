import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    allowedHosts: [".cdpad.io"],
    proxy: { "/api": { target: "http://localhost:3001", ws: true } },
  },
});
