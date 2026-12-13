// Refresh from the built modern SignMaker workspace (cd60c110), whose
// fsw-signmaker and fsw-sequence are absent from the npm release.
// node vendor/signmaker.mjs ~/Projects/sutton-signwriting
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(process.argv[2]);
const { build } = createRequire(root + '/package.json')('esbuild');
await build({
  stdin: {
    resolveDir: root + '/packages/sgnw-components/dist/components',
    contents: "import './fsw-signmaker.js'; import './fsw-palette.js'; import './fsw-sign.js';",
  },
  bundle: true, format: 'esm', minify: true, outfile: 'public/signmaker.js',
  banner: { js: '/*! Sutton SignWriting sgnw-components (MIT), cd60c110. See vendor/signmaker.mjs */' },
  plugins: [{ name: 'signpuddle', setup(build) {
    build.onLoad({ filter: /components\/(fsw.*|dom|font)\.js$/ }, async ({ path }) => {
      let contents = await readFile(path, 'utf8');
      // Use the localized labels supplied on the palette host.
      if (path.endsWith('/fsw-palette.js')) {
        contents = contents.replace(/"aria-label":"(Home|Up|More|Lower)"/g,
          (_, label) => '"aria-label":this.dataset.' + label.toLowerCase());
      }
      // SVG presentation attributes work under the site's strict style policy.
      contents = contents.replace(/style="pointer-events:none;font-family:'(SuttonSignWriting\w+)';font-size:30px;"/g,
        'pointer-events="none" font-family="$1" font-size="30px"');
      // Keep canonical lowercase hex, including rotations a–f.
      contents = contents.replaceAll('.toUpperCase()', '');
      // Pointer listeners live on the inner button, not the shadow host.
      contents = contents.replace(/this.el.setPointerCapture\((\w+)\.pointerId\)/g,
        '$1.currentTarget.setPointerCapture($1.pointerId)');
      // document.elementsFromPoint stops at the SignMaker shadow host.
      contents = contents.replace('document.elementsFromPoint(e,o)',
        'document.elementsFromPoint(e,o).flatMap(el=>el.localName==="fsw-signmaker"?el.shadowRoot.elementsFromPoint(e,o):[el])');
      // browse.css already declares the local fonts. Skip the CDN stylesheet.
      if (path.endsWith('/font.js')) contents = contents.replace(/^const t=function.*?;let n=\{\};/s,
        'const t=()=>{};let n={};');
      return { contents };
    });
  } }],
});
