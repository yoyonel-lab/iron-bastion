import js from '@eslint/js';
import globals from 'globals';
import sonarjs from 'eslint-plugin-sonarjs';
import jsdoc from 'eslint-plugin-jsdoc';

export default [
  {
    ignores: ['vendor/**', 'node_modules/**', 'dist/**', 'coverage/**'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js', 'api/assets/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
      },
    },
    plugins: {
      sonarjs,
      jsdoc,
    },
    settings: {
      jsdoc: {
        mode: 'typescript',
      },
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
      'jsdoc/require-jsdoc': [
        'error',
        {
          publicOnly: true,
          checkGetters: false,
          checkSetters: false,
          require: {
            FunctionDeclaration: true,
            ClassDeclaration: true,
            ArrowFunctionExpression: false,
            FunctionExpression: false,
            MethodDefinition: false,
          },
          contexts: [
            'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > ArrowFunctionExpression',
            'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > FunctionExpression',
            'ExportDefaultDeclaration > ArrowFunctionExpression',
            'ExportDefaultDeclaration > FunctionExpression',
          ],
        },
      ],
      'jsdoc/check-param-names': ['error', { checkDestructured: false }],
      'jsdoc/check-tag-names': ['error', { definedTags: ['ts-check', 'remarks', 'internal'] }],
      'jsdoc/require-returns-check': 'error',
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
                '../physics/*',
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
              group: ['../audio/*', '../input/*', '../app/*', '../gameplay/*', '../ui/*', '../entities/*'],
              message:
                'src/graphics must remain decoupled from audio, input, gameplay, ui, entities, and app orchestration.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/ui/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '../gameplay/*',
                '../physics/*',
                '../entities/*',
                '../graphics/*',
                '../audio/*',
                '../input/*',
                '../app/*',
              ],
              message: 'src/ui must stay pure presentation and only import ../core/* or sibling ./ui modules.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'src/gameplay/**/*.js',
      'src/physics/**/*.js',
      'src/app/outboxConsumer.js',
      'src/app/appController.js',
      'src/app/profilerProvider.js',
      'src/app/dynamicResScaler.js',
      'src/input/actions.js',
      'src/input/keyboardMouse.js',
      'src/input/gamepad.js',
      'src/main.js',
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'document',
          message: 'Direct DOM access is forbidden outside src/ui/ (and touch/boot adapters).',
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
    files: ['src/**/*.js'],
    ignores: ['src/app/debugWiring.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['*studioLiveBridge*'],
              message:
                'src/app/studioLiveBridge.js is dev-only and may only be lazily imported by src/app/debugWiring.js (stubbed noop in prod).',
            },
            {
              group: ['*studioWorkbench*'],
              message:
                'src/app/studioWorkbench.js is dev-only and may only be lazily imported by src/app/debugWiring.js (stubbed noop in prod).',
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
