# Tree-sitter grammars

These WebAssembly grammars are bundled into the Worker for syntax validation.
Each grammar's license is included in its directory.

| Language | Source package | Version |
| --- | --- | --- |
| C | `tree-sitter-c` | 0.24.1 |
| C++ | `tree-sitter-cpp` | 0.23.4 |
| CSS | `tree-sitter-css` | 0.25.0 |
| Java | `tree-sitter-java` | 0.23.5 |
| PHP | `tree-sitter-php` | 0.24.2 |
| Python | `tree-sitter-python` | 0.25.0 |
| TypeScript and TSX | `tree-sitter-typescript` | 0.23.2 |
| Haxe | `tree-sitter-haxe` | 0.13.0 |

The Haxe module was compiled from the package's generated parser and scanner
with Tree-sitter CLI 0.27.2. Run `npm.cmd run test:grammars` to verify every
bundled grammar recognizes both valid and invalid syntax samples.
