import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  define: {
    global: "globalThis",
  },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg"],
      manifest: {
        name: "Photo Vault",
        short_name: "Vault",
        description: "Private photo and video vault",
        theme_color: "#1C2B4A",
        background_color: "#F7F8FA",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      },
      workbox: {
        navigateFallback: "/index.html",
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/derived/") && url.pathname.endsWith("thumb.webp"),
            handler: "CacheFirst",
            options: {
              cacheName: "photovault-thumbs",
              expiration: { maxEntries: 2000, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: ({ request }) => request.destination === "style" || request.destination === "script" || request.destination === "font",
            handler: "StaleWhileRevalidate",
            options: { cacheName: "photovault-shell" },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": process.env.VAULT_API_URL ?? "http://localhost:8787",
    },
  },
});
