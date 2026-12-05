#!/bin/bash
# Exercise the actual Metro input to Hermes, including Xcode's unminified output.
# Arguments are the bundle and the matching Hermes CocoaPods destroot.
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
frameworks="$2/Library/Frameworks/macosx"
unset IPHONEOS_DEPLOYMENT_TARGET
export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
xcrun --sdk macosx clang++ -std=c++20 -I"$2/include" -F"$frameworks" -framework hermesvm \
  -Wl,-rpath,"$frameworks" -x c++ -o "$dir/check" - <<'CPP'
#include <hermes/hermes.h>
#include <iostream>
#include <sstream>
int main() {
  auto runtime = facebook::hermes::makeHermesRuntime();
  try {
    std::ostringstream source;
    source << std::cin.rdbuf();
    auto buffer = std::make_shared<facebook::jsi::StringBuffer>(source.str());
    auto result = runtime->evaluateJavaScript(buffer, "receipt-bundle");
    std::cout << result.toString(*runtime).utf8(*runtime) << std::endl;
  } catch (const std::exception &error) {
    std::cerr << error.what() << std::endl;
    return 1;
  }
}
CPP
"${NODE_BINARY:-node}" - "$1" <<'JS' | "$dir/check"
const bundle = require('fs').readFileSync(process.argv[2], 'utf8');
const modules = bundle.split('\n__r(')[0];
const parser = modules.split('\n__d(').find(module => /\.parseDeviceReceipt\s*=/.test(module));
const id = parser?.match(/},\s*(\d+),\s*\[[\d,\s]*\]\);\s*$/)?.[1];
if (!id || modules === bundle) throw Error('Receipt parser missing from Metro release bundle');
console.log('var global=this;'+modules);
console.log(`
global.ErrorUtils = {reportFatalError: function(error) { throw error; }};
// Exercise phones without this optional Intl API even if host Hermes gains it.
Intl.supportedValuesOf = undefined;
const parse = __r(${id}).parseDeviceReceipt;
const primary = {version:1, source:'apple_vision', complete:true, pagesRead:1,
  totalPages:1, durationMs:20,
  text:'CLOVER QA CAFE\\n11/19/2026\\nCoffee 80.00\\nTotal PHP 80.00'};
const p = parse({primary}, 'PHP').preview;
if (p.merchantName !== 'CLOVER QA CAFE' || p.currency !== 'PHP' ||
    !String(p.billDate).startsWith('2026-11-19') || p.total !== '80.00' ||
    p.items.length !== 1 || p.items[0].description !== 'Coffee' ||
    p.items[0].amount !== '80.00') throw Error('Incorrect first preview');
'PASS bundled receipt parser in Hermes';
`);
JS
