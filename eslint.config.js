import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import astro from 'eslint-plugin-astro';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
    // Global ignores
    {
        ignores: [
            'dist/**',
            'public/**',
            '.astro/**',
            'node_modules/**',
            'src/utils/city-roads/pbf.js', // bundled third-party lib
            'src/env.d.ts', // auto-generated
        ],
    },

    // JS/TS base
    js.configs.recommended,
    ...tseslint.configs.recommended,

    // Astro
    ...astro.configs.recommended,

    // React hooks
    {
        files: ['**/*.{tsx,jsx}'],
        plugins: { 'react-hooks': reactHooks },
        rules: {
            ...reactHooks.configs.recommended.rules,
            // Allow synchronous setState in effects for GSAP/motion animation & hydration patterns
            'react-hooks/exhaustive-deps': 'warn',
            'react-hooks/set-state-in-effect': 'warn',
        },
    },

    // Project-wide rule overrides
    {
        rules: {
            // Allow explicit `any` in this project (progressive adoption)
            '@typescript-eslint/no-explicit-any': 'warn',
            // Allow unused vars prefixed with _
            '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
            // Allow empty catch clauses (common in Astro configs)
            'no-empty': ['error', { allowEmptyCatch: true }],
            // Allow @ts-ignore (progressive migration to @ts-expect-error)
            '@typescript-eslint/ban-ts-comment': 'warn',
            // Allow triple-slash references (needed for Astro types)
            '@typescript-eslint/triple-slash-reference': 'off',
            // Allow unused expressions (ternary side-effects in React JSX)
            '@typescript-eslint/no-unused-expressions': 'off',
            // Allow useless assignments (animation patterns)
            'no-useless-assignment': 'off',
        },
    },

    // Config, script, and test files — Node globals and relaxed rules
    {
        files: ['*.config.{js,mjs,ts}', 'scripts/**', 'tests/**'],
        languageOptions: {
            globals: {
                console: 'readonly',
                process: 'readonly',
                URL: 'readonly',
                setTimeout: 'readonly',
                __dirname: 'readonly',
                __filename: 'readonly',
            },
        },
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            'no-undef': 'off',
        },
    },

    // Workers (Cloudflare runtime globals)
    {
        files: ['workers/**'],
        languageOptions: {
            globals: {
                console: 'readonly',
                URL: 'readonly',
                Request: 'readonly',
                Response: 'readonly',
                Headers: 'readonly',
                TransformStream: 'readonly',
                TextEncoder: 'readonly',
                setTimeout: 'readonly',
                ArrayBuffer: 'readonly',
                Uint8Array: 'readonly',
            },
        },
        rules: {
            '@typescript-eslint/no-explicit-any': 'warn',
            'no-undef': 'off',
        },
    },
);
