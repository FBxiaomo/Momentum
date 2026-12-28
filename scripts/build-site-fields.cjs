/* Regenerate the standalone website's copy of the chat fields after engine changes.
   A classic script also supports opening docs/index.html directly over file://. */
const { buildSync } = require('esbuild')
const { resolve } = require('node:path')

buildSync({
  absWorkingDir: resolve(__dirname, '..'),
  stdin: {
    contents: "export { fields } from './app/renderer/src/components/light-field/engine.js'",
    resolveDir: resolve(__dirname, '..')
  },
  bundle: true,
  format: 'iife',
  globalName: 'MomentumLight',
  minify: true,
  target: 'es2020',
  outfile: 'docs/assets/chat-fields.js',
  banner: { js: '// Generated from the Momentum new-chat engine by node scripts/build-site-fields.cjs' }
})
