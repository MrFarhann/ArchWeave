# Configuration

The preview supports a single data-only JSON file at the project root, `archweave.config.json`:

```json
{
  "schemaVersion": 1
}
```

`init` creates this file without overwriting an existing file. The reader accepts only `schemaVersion: 1`, rejects unknown keys and non-regular or symlinked config files, and limits the file to 64 KiB. A missing file uses current defaults. This is basic initialization; discovery options, workspace rules, architecture policies, plugins, and executable configuration are not implemented.

Source discovery uses nested `.gitignore` files and fixed exclusions. Workspace membership comes from pnpm or package.json workspace declarations. Neither framework detection nor initialization changes architecture rules automatically. See [security](SECURITY.md) and [implementation status](../IMPLEMENTATION_STATUS.md) for current boundaries.
