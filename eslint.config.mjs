import js from '@eslint/js';
import globals from 'globals';
import sonarjs from 'eslint-plugin-sonarjs';

export default [
  {
    ignores: ['vendor/**', 'node_modules/**', 'coverage/**'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
      },
    },
    plugins: {
      sonarjs,
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'sonarjs/cognitive-complexity': ['warn', 15],
      'sonarjs/no-identical-functions': 'error',
      'sonarjs/no-collapsible-if': 'warn',
      'sonarjs/no-duplicated-branches': 'error',
    },
  },
  {
    files: ['src/core/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '../entities/*',
                '../gameplay/*',
                '../graphics/*',
                '../audio/*',
                '../input/*',
                '../ui/*',
                '../app/*',
              ],
              message: 'src/core must stay foundational and cannot import higher layers.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/entities/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../gameplay/*', '../audio/*', '../ui/*', '../app/*', '../input/*'],
              message: 'src/entities cannot import simulation, audio, input, ui, or app layers.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/gameplay/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '../audio/*',
                '../ui/*',
                '../graphics/*',
                '../app/*',
                '../input/haptics*',
                '../input/gamepad*',
                '../input/touchControls*',
                '../input/keyboardMouse*',
              ],
              message: 'src/gameplay must stay pure and emit presentation events via outbox.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/input/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../gameplay/*', '../audio/*', '../ui/*', '../graphics/*', '../app/*', '../physics/*'],
              message:
                'src/input adapters cannot directly import simulation, physics, audio, graphics, ui, or app.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/physics/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../graphics/*', '../audio/*', '../ui/*', '../app/*', '../input/*', '../entities/*'],
              message:
                'src/physics must remain pure mathematical/geometric simulation without rendering, audio, or UI.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/graphics/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../audio/*', '../input/*', '../app/*', '../gameplay/*'],
              message: 'src/graphics must remain decoupled from audio, input, gameplay, and app orchestration.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/audio/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../graphics/*', '../physics/*', '../gameplay/*', '../ui/*', '../app/*', '../entities/*'],
              message: 'src/audio must remain dedicated to audio processing only.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    plugins: {
      sonarjs,
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'sonarjs/cognitive-complexity': ['warn', 15],
    },
  },
];
