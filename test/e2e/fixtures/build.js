// Bundles the React fixtures (production build, minified like a real site).
const path = require('node:path');
const esbuild = require('esbuild');

esbuild.buildSync({
  entryPoints: ['rhf', 'rhf-custom', 'formik'].map((name) => path.join(__dirname, 'src', `${name}.jsx`)),
  outdir: path.join(__dirname, 'dist'),
  bundle: true,
  minify: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
