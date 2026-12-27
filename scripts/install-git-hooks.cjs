if (require('node:fs').existsSync('.git'))
  require('node:child_process').execFileSync(process.execPath, ['node_modules/husky/bin.js'], { stdio: 'inherit' });
