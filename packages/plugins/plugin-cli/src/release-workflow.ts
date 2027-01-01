export const pluginReleaseWorkflow = `name: Release 567 Agent plugin
on:
  push:
    tags: ['v*']

permissions:
  contents: read

jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Check tag and plugin version
        run: |
          node --input-type=commonjs <<'NODE'
          const { version } = require('./plugin.json');
          if (process.env.GITHUB_REF_NAME !== 'v' + version || require('./package.json').version !== version) {
            throw new Error('The tag must match the versions in plugin.json and package.json');
          }
          NODE
      - run: npm ci
      - run: npm run validate
      - run: npm run check
      - run: npm run build
      - run: npm run pack
      - uses: actions/upload-artifact@v4
        with:
          name: plugin
          path: release/*.567plugin
          if-no-files-found: error
  release:
    needs: package
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/download-artifact@v4
        with:
          name: plugin
          path: release
      - name: Publish plugin archive
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          flags=(--verify-tag --generate-notes)
          if [[ "$GITHUB_REF_NAME" == *-* ]]; then
            flags+=(--prerelease)
          fi
          gh release create "$GITHUB_REF_NAME" release/*.567plugin --repo "$GITHUB_REPOSITORY" "\${flags[@]}"
`;
