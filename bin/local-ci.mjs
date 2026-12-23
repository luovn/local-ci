#!/usr/bin/env node
import { main } from '../src/cli.mjs';

main(process.argv.slice(2)).catch((err) => {
  console.error(`local-ci 执行异常: ${err.message}`);
  process.exit(1);
});
