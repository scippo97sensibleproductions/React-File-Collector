import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";

// https://vite.dev/config/
export default defineConfig({
    server: {
        port: 1420,
    },
    base: './',
    plugins: [
        TanStackRouterVite({
            target: 'react',
            autoCodeSplitting: true,
        }),
        react({
        }),
    ],
    resolve: {
        alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
        },
    },
    build: {
        target: 'esnext',
        minify: true,
        cssMinify: true,
        cssCodeSplit: true,
        sourcemap: false,
        reportCompressedSize: false,
        chunkSizeWarningLimit: 1000,
        rolldownOptions: {
            output: {
                manualChunks(id) {
                    if (id.includes('node_modules')) {
                        if (id.includes('react') || id.includes('react-dom') || id.includes('scheduler')) {
                            return 'react-vendor';
                        }
                        if (id.includes('@mantine') || id.includes('@tabler')) {
                            return 'mantine-vendor';
                        }
                        if (id.includes('@lingui')) {
                            return 'lingui-vendor';
                        }
                        if (id.includes('date-fns') || id.includes('lodash') || id.includes('axios')) {
                            return 'utils-vendor';
                        }
                    }
                },
            },
        },
    },
});
