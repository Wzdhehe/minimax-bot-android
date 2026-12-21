// SPDX-License-Identifier: AGPL-3.0-only
// Restricted JavaScript subset parser. No host eval, Function or vm module is
// used anywhere: the lexer and recursive-descent parser only produce plain AST
// nodes that the sandboxed interpreter in bunny-js-runtime.mjs walks itself.

export class JsSyntaxError extends Error {
  constructor(message, line = 1, column = 1, code = 'syntax_error') {
    super(message);
    this.name = 'JsSyntaxError';
    this.code = code;
    this.line = line;
    this.column = column;
  }
}

export const JS_PARSER_LIMITS = Object.freeze({
  maxTokens: 60000,
  maxNodes: 40000,
  maxDepth: 160,
});

const TICK = String.fromCharCode(96);
const TEMPLATE_OPEN = '$' + '{';

const KEYWORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void',
  'while', 'with', 'yield', 'await', 'async', 'static',
]);

const UNSUPPORTED_WORDS = new Set([
  'class', 'debugger', 'delete', 'enum', 'export', 'extends', 'import',
  'instanceof', 'new', 'super', 'switch', 'this', 'with', 'yield', 'await', 'async', 'static',
]);

const BLOCKED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

const PUNCTUATORS = [
  '>>>=', '===', '!==', '>>>', '**=', '<<=', '>>=', '&&=', '||=', '??=', '...',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=',
  '*=', '/=', '%=', '**', '<<', '>>', '&=', '|=', '^=',
  '(', ')', '{', '}', '[', ']', ';', ',', '.', ':', '?', '+', '-', '*', '/', '%',
  '<', '>', '!', '~', '&', '|', '^', '=',
].sort((a, b) => b.length - a.length || a.localeCompare(b));

const BINARY_PRECEDENCE = new Map([
  ['??', 1], ['||', 2], ['&&', 3],
  ['|', 4], ['^', 5], ['&', 6],
  ['==', 7], ['!=', 7], ['===', 7], ['!==', 7],
  ['<', 8], ['<=', 8], ['>', 8], ['>=', 8], ['in', 8],
  ['<<', 9], ['>>', 9], ['>>>', 9],
  ['+', 10], ['-', 10],
  ['*', 11], ['/', 11], ['%', 11],
  ['**', 12],
]);

const ASSIGNMENT_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '&&=', '||=', '??=', '&=', '|=', '^=', '<<=', '>>=', '>>>=']);

function isIdentifierStart(ch) {
  return ch !== undefined && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$');
}

function isIdentifierPart(ch) {
  return isIdentifierStart(ch) || (ch !== undefined && ch >= '0' && ch <= '9');
}

function isDigit(ch) {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v' || ch === '\u00a0' || ch === '\ufeff';
}

function isValidBindingName(name) {
  return typeof name === 'string' && name.length > 0 && name !== 'undefined' && !KEYWORDS.has(name) && !BLOCKED_NAMES.has(name);
}

class Tokenizer {
  constructor(source, startLine = 1, startColumn = 1) {
    this.src = String(source);
    if (this.src.charCodeAt(0) === 0xfeff) this.src = this.src.slice(1);
    this.i = 0;
    this.line = startLine;
    this.column = startColumn;
  }

  peek(offset = 0) {
    return this.src[this.i + offset];
  }

  advance() {
    const ch = this.src[this.i++];
    if (ch === '\r') {
      if (this.src[this.i] === '\n') this.i += 1;
      this.line += 1;
      this.column = 1;
    } else if (ch === '\n') {
      this.line += 1;
      this.column = 1;
    } else {
      this.column += 1;
    }
    return ch;
  }

  error(message, code = 'syntax_error', line = this.line, column = this.column) {
    throw new JsSyntaxError(message, line, column, code);
  }

  skipSpaceAndComments() {
    for (;;) {
      const ch = this.peek();
      if (isWhitespace(ch)) {
        this.advance();
        continue;
      }
      if (ch === '/' && this.peek(1) === '/') {
        this.advance();
        this.advance();
        while (this.i < this.src.length && this.peek() !== '\n' && this.peek() !== '\r') this.advance();
        continue;
      }
      if (ch === '/' && this.peek(1) === '*') {
        const startLine = this.line;
        const startColumn = this.column;
        this.advance();
        this.advance();
        let closed = false;
        while (this.i < this.src.length) {
          if (this.peek() === '*' && this.peek(1) === '/') {
            this.advance();
            this.advance();
            closed = true;
            break;
          }
          this.advance();
        }
        if (!closed) this.error('Unterminated block comment', 'syntax_error', startLine, startColumn);
        continue;
      }
      break;
    }
  }

  readEscape() {
    const ch = this.advance();
    if (ch === undefined) this.error('Unterminated string escape');
    if (ch === 'n') return '\n';
    if (ch === 'r') return '\r';
    if (ch === 't') return '\t';
    if (ch === 'b') return '\b';
    if (ch === 'f') return '\f';
    if (ch === 'v') return '\v';
    if (ch === '0') {
      if (isDigit(this.peek())) this.error('Octal escapes are not supported');
      return '\0';
    }
    if (ch === '\r' || ch === '\n') return '';
    if (ch === 'x') {
      const hex = this.src.slice(this.i, this.i + 2);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.error('Invalid hexadecimal escape');
      this.advance();
      this.advance();
      return String.fromCharCode(parseInt(hex, 16));
    }
    if (ch === 'u') {
      if (this.peek() === '{') {
        this.advance();
        let hex = '';
        while (this.i < this.src.length && this.peek() !== '}') hex += this.advance();
        if (this.peek() !== '}') this.error('Unterminated unicode escape');
        this.advance();
        if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) this.error('Invalid unicode escape');
        const code = parseInt(hex, 16);
        if (code > 0x10ffff) this.error('Unicode escape out of range');
        return String.fromCodePoint(code);
      }
      const hex = this.src.slice(this.i, this.i + 4);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.error('Invalid unicode escape');
      for (let k = 0; k < 4; k++) this.advance();
      return String.fromCharCode(parseInt(hex, 16));
    }
    return ch;
  }

  readString(quote) {
    const startLine = this.line;
    const startColumn = this.column;
    this.advance();
    let out = '';
    while (this.i < this.src.length) {
      const ch = this.peek();
      if (ch === quote) {
        this.advance();
        return out;
      }
      if (ch === '\n' || ch === '\r') this.error('Unterminated string literal', 'syntax_error', startLine, startColumn);
      if (ch === '\\') {
        this.advance();
        out += this.readEscape();
        continue;
      }
      out += this.advance();
    }
    this.error('Unterminated string literal', 'syntax_error', startLine, startColumn);
  }

  readQuotedRaw(quote) {
    let out = this.advance();
    const startLine = this.line;
    const startColumn = this.column;
    while (this.i < this.src.length) {
      const ch = this.peek();
      if (ch === '\n' || ch === '\r') this.error('Unterminated string literal', 'syntax_error', startLine, startColumn);
      if (ch === '\\') {
        out += this.advance();
        if (this.i < this.src.length) out += this.advance();
        continue;
      }
      out += this.advance();
      if (ch === quote) return out;
    }
    this.error('Unterminated string literal', 'syntax_error', startLine, startColumn);
  }

  readRawComment() {
    if (this.peek(1) === '/') {
      let out = this.advance() + this.advance();
      while (this.i < this.src.length && this.peek() !== '\n' && this.peek() !== '\r') out += this.advance();
      return out;
    }
    const startLine = this.line;
    const startColumn = this.column;
    let out = this.advance() + this.advance();
    while (this.i < this.src.length) {
      if (this.peek() === '*' && this.peek(1) === '/') {
        out += this.advance() + this.advance();
        return out;
      }
      out += this.advance();
    }
    this.error('Unterminated block comment', 'syntax_error', startLine, startColumn);
  }

  readNestedTemplateRaw() {
    const startLine = this.line;
    const startColumn = this.column;
    let out = this.advance();
    while (this.i < this.src.length) {
      const ch = this.peek();
      if (ch === TICK) {
        out += this.advance();
        return out;
      }
      if (ch === '\\') {
        out += this.advance();
        if (this.i < this.src.length) out += this.advance();
        continue;
      }
      if (ch === '$' && this.peek(1) === '{') {
        out += this.advance() + this.advance();
        out += this.readTemplateExpressionBody();
        out += '}';
        continue;
      }
      out += this.advance();
    }
    this.error('Unterminated template literal', 'syntax_error', startLine, startColumn);
  }

  readTemplateExpressionBody() {
    let out = '';
    let depth = 1;
    while (this.i < this.src.length) {
      const ch = this.peek();
      if (ch === "'" || ch === '"') {
        out += this.readQuotedRaw(ch);
        continue;
      }
      if (ch === TICK) {
        out += this.readNestedTemplateRaw();
        continue;
      }
      if (ch === '/' && (this.peek(1) === '/' || this.peek(1) === '*')) {
        out += this.readRawComment();
        continue;
      }
      if (ch === '{') {
        depth += 1;
        out += this.advance();
        continue;
      }
      if (ch === '}') {
        depth -= 1;
        this.advance();
        if (depth === 0) return out;
        out += '}';
        continue;
      }
      out += this.advance();
    }
    this.error('Unterminated template expression');
  }

  readNumber() {
    const start = this.i;
    if (this.peek() === '0' && (this.peek(1) === 'x' || this.peek(1) === 'X')) {
      this.advance();
      this.advance();
      let digits = '';
      while (/[0-9a-fA-F]/.test(this.peek() ?? '')) digits += this.advance();
      if (!digits) this.error('Invalid hexadecimal number');
      if (isIdentifierStart(this.peek())) this.error('Invalid number literal');
      return parseInt(digits, 16);
    }
    if (this.peek() === '0' && (this.peek(1) === 'b' || this.peek(1) === 'B')) {
      this.advance();
      this.advance();
      let digits = '';
      while (this.peek() === '0' || this.peek() === '1') digits += this.advance();
      if (!digits) this.error('Invalid binary number');
      if (isIdentifierStart(this.peek())) this.error('Invalid number literal');
      return parseInt(digits, 2);
    }
    if (this.peek() === '0' && (this.peek(1) === 'o' || this.peek(1) === 'O')) {
      this.advance();
      this.advance();
      let digits = '';
      while (/[0-7]/.test(this.peek() ?? '')) digits += this.advance();
      if (!digits) this.error('Invalid octal number');
      if (isIdentifierStart(this.peek())) this.error('Invalid number literal');
      return parseInt(digits, 8);
    }
    while (isDigit(this.peek())) this.advance();
    if (this.peek() === '.' && isDigit(this.peek(1))) {
      this.advance();
      while (isDigit(this.peek())) this.advance();
    } else if (this.peek() === '.' && this.peek(1) === '.') {
      this.advance();
    }
    if (this.peek() === 'e' || this.peek() === 'E') {
      this.advance();
      if (this.peek() === '+' || this.peek() === '-') this.advance();
      let digits = '';
      while (isDigit(this.peek())) digits += this.advance();
      if (!digits) this.error('Invalid exponent');
    }
    if (isIdentifierStart(this.peek())) this.error('Invalid number literal');
    const raw = this.src.slice(start, this.i);
    return Number(raw);
  }

  tokenize() {
    const tokens = [];
    for (;;) {
      this.skipSpaceAndComments();
      if (this.i >= this.src.length) {
        tokens.push({ type: 'eof', value: null, line: this.line, column: this.column });
        break;
      }
      if (tokens.length >= JS_PARSER_LIMITS.maxTokens) {
        this.error('Script is too large', 'script_limit');
      }
      const line = this.line;
      const column = this.column;
      const ch = this.peek();
      if (isIdentifierStart(ch)) {
        let name = '';
        while (isIdentifierPart(this.peek())) name += this.advance();
        tokens.push({ type: 'name', value: name, line, column });
        continue;
      }
      if (isDigit(ch) || (ch === '.' && isDigit(this.peek(1)))) {
        tokens.push({ type: 'number', value: this.readNumber(), line, column });
        continue;
      }
      if (ch === "'" || ch === '"') {
        tokens.push({ type: 'string', value: this.readString(ch), line, column });
        continue;
      }
      if (ch === TICK) {
        tokens.push(this.readTemplateToken(line, column));
        continue;
      }
      let matched = null;
      for (const op of PUNCTUATORS) {
        if (this.src.startsWith(op, this.i)) {
          matched = op;
          break;
        }
      }
      if (!matched) {
        this.error('Unexpected character', 'syntax_error', line, column);
      }
      for (let k = 0; k < matched.length; k++) this.advance();
      tokens.push({ type: 'punct', value: matched, line, column });
    }
    return tokens;
  }

  readTemplateToken(line, column) {
    this.advance();
    const quasis = [];
    const expressions = [];
    let current = '';
    for (;;) {
      if (this.i >= this.src.length) this.error('Unterminated template literal');
      const ch = this.peek();
      if (ch === TICK) {
        this.advance();
        quasis.push(current);
        break;
      }
      if (ch === '\\') {
        this.advance();
        current += this.readEscape();
        continue;
      }
      if (ch === '$' && this.peek(1) === '{') {
        this.advance();
        this.advance();
        quasis.push(current);
        current = '';
        const exprLine = this.line;
        const exprColumn = this.column;
        const source = this.readTemplateExpressionBody();
        expressions.push({ source, line: exprLine, column: exprColumn });
        continue;
      }
      if (ch === '\r') {
        this.advance();
        current += '\n';
        continue;
      }
      current += this.advance();
    }
    return { type: 'template', quasis, expressions, line, column };
  }
}

class Parser {
  constructor(tokens, options = {}) {
    this.tokens = tokens;
    this.i = 0;
    this.ptc = options.ptc === true;
    this.maxNodes = options.maxNodes ?? JS_PARSER_LIMITS.maxNodes;
    this.maxDepth = options.maxDepth ?? JS_PARSER_LIMITS.maxDepth;
    this.nodeCount = 0;
    this.depth = 0;
    this.noIn = 0;
    this.loopDepth = 0;
  }

  parseLoopBody() {
    this.loopDepth += 1;
    try {
      return this.parseStatement();
    } finally {
      this.loopDepth -= 1;
    }
  }

  parseFunctionBody() {
    const saved = this.loopDepth;
    this.loopDepth = 0;
    try {
      return this.parseBlock();
    } finally {
      this.loopDepth = saved;
    }
  }

  peek(offset = 0) {
    return this.tokens[Math.min(this.i + offset, this.tokens.length - 1)];
  }

  next() {
    const token = this.tokens[this.i];
    if (this.i < this.tokens.length - 1) this.i += 1;
    return token;
  }

  check(type, value) {
    const token = this.peek();
    return token.type === type && (value === undefined || token.value === value);
  }

  checkName(value) {
    const token = this.peek();
    return token.type === 'name' && token.value === value;
  }

  match(type, value) {
    if (!this.check(type, value)) return false;
    this.next();
    return true;
  }

  matchName(value) {
    if (!this.checkName(value)) return false;
    this.next();
    return true;
  }

  expect(type, value, message) {
    const token = this.peek();
    if (token.type !== type || (value !== undefined && token.value !== value)) {
      this.error(message || 'Expected ' + (value !== undefined ? "'" + value + "'" : type), token);
    }
    return this.next();
  }

  error(message, token = this.peek(), code = 'syntax_error') {
    throw new JsSyntaxError(message, token.line, token.column, code);
  }

  unsupported(feature, token = this.peek()) {
    throw new JsSyntaxError('Unsupported syntax: ' + feature, token.line, token.column, 'syntax_error');
  }

  make(type, props, loc) {
    this.nodeCount += 1;
    if (this.nodeCount > this.maxNodes) {
      this.error('Script is too complex', loc, 'script_limit');
    }
    return { type, ...props, line: loc?.line ?? 1, column: loc?.column ?? 1 };
  }

  enter(token = this.peek()) {
    this.depth += 1;
    if (this.depth > this.maxDepth) this.error('Script is nested too deeply', token, 'script_limit');
  }

  leave() {
    this.depth -= 1;
  }

  parseProgram() {
    const body = [];
    const start = this.peek();
    while (!this.check('eof')) body.push(this.parseStatement());
    return this.make('Program', { body }, start);
  }

  parseStatement() {
    this.enter();
    try {
      const token = this.peek();
      if (token.type === 'punct' && token.value === ';') {
        this.next();
        return this.make('EmptyStatement', {}, token);
      }
      if (token.type === 'punct' && token.value === '{') {
        return this.parseBlock();
      }
      if (token.type === 'name') {
        if (UNSUPPORTED_WORDS.has(token.value) && !(this.ptc && token.value === "await")) this.unsupported("keyword '" + token.value + "'", token);
        if (token.value === 'let' || token.value === 'const' || token.value === 'var') {
          return this.parseVariableStatement();
        }
        if (token.value === 'function') return this.parseFunctionDeclaration();
        if (token.value === 'if') return this.parseIfStatement();
        if (token.value === 'for') return this.parseForStatement();
        if (token.value === 'while') return this.parseWhileStatement();
        if (token.value === 'do') return this.parseDoWhileStatement();
        if (token.value === 'return') return this.parseReturnStatement();
        if (token.value === 'break' || token.value === 'continue') return this.parseBreakContinue(token.value);
        if (token.value === 'throw') return this.parseThrowStatement();
        if (token.value === 'try') return this.parseTryStatement();
        if (token.value === 'else' || token.value === 'catch' || token.value === 'finally' || token.value === 'case' || token.value === 'default') {
          this.error("Unexpected '" + token.value + "'", token);
        }
        if (token.value === 'true' || token.value === 'false' || token.value === 'null') {
          // fall through to expression statement (literal expression)
        } else if (KEYWORDS.has(token.value) && !(this.ptc && token.value === 'await') && token.value !== 'typeof' && token.value !== 'void' && token.value !== 'in') {
          this.error("Unexpected '" + token.value + "'", token);
        }
      }
      const expression = this.parseExpression();
      this.consumeSemicolon();
      return this.make('ExpressionStatement', { expression }, token);
    } finally {
      this.leave();
    }
  }

  consumeSemicolon() {
    if (this.check('punct', ';')) {
      this.next();
      return;
    }
    if (this.check('eof') || this.check('punct', '}')) return;
    const prev = this.tokens[this.i - 1];
    const next = this.peek();
    if (prev && next.line > prev.line) return;
    this.error('Expected semicolon', next);
  }

  parseBlock() {
    const open = this.expect('punct', '{');
    const body = [];
    while (!this.check('punct', '}')) {
      if (this.check('eof')) this.error("Expected '}'", open);
      body.push(this.parseStatement());
    }
    this.expect('punct', '}', "Expected '}'");
    return this.make('BlockStatement', { body }, open);
  }

  parseVariableStatement() {
    const kindToken = this.next();
    const declarations = this.parseVariableDeclarators(kindToken.value);
    this.consumeSemicolon();
    return this.make('VariableDeclaration', { kind: kindToken.value, declarations }, kindToken);
  }

  parseVariableDeclarators(kind, single = false) {
    const declarations = [];
    for (;;) {
      const start = this.peek();
      const pattern = this.parsePattern();
      let init = null;
      if (this.match('punct', '=')) {
        init = this.parseAssignment();
      } else if (kind === 'const') {
        this.error('Missing initializer in const declaration', start);
      }
      declarations.push({ pattern, init });
      if (single || !this.match('punct', ',')) break;
    }
    return declarations;
  }

  parseBindingElement() {
    const start = this.peek();
    const pattern = this.parsePattern();
    if (!this.match('punct', '=')) return pattern;
    const right = this.parseAssignment();
    return this.make('AssignmentPattern', { left: pattern, right }, start);
  }

  parsePattern() {
    this.enter();
    try {
      const token = this.peek();
      if (token.type === 'name') {
        if (!isValidBindingName(token.value)) this.error('Invalid binding identifier', token);
        this.next();
        return this.make('Identifier', { name: token.value }, token);
      }
      if (token.type === 'punct' && token.value === '[') {
        this.next();
        const elements = [];
        while (!this.check('punct', ']')) {
          if (this.check('eof')) this.error("Expected ']'", token);
          if (this.match('punct', ',')) {
            elements.push(null);
            continue;
          }
          if (this.match('punct', '...')) {
            const argument = this.parsePattern();
            elements.push(this.make('RestPattern', { argument }, token));
            this.match('punct', ',');
            break;
          }
          elements.push(this.parseBindingElement());
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', ']', "Expected ']'");
        return this.make('ArrayPattern', { elements }, token);
      }
      if (token.type === 'punct' && token.value === '{') {
        this.next();
        const properties = [];
        while (!this.check('punct', '}')) {
          if (this.check('eof')) this.error("Expected '}'", token);
          if (this.match('punct', '...')) {
            const argument = this.parsePattern();
            properties.push(this.make('RestPattern', { argument }, token));
            this.match('punct', ',');
            break;
          }
          const keyToken = this.peek();
          let key;
          if (keyToken.type === 'name') {
            key = keyToken.value;
            this.next();
          } else if (keyToken.type === 'string') {
            key = keyToken.value;
            this.next();
          } else if (keyToken.type === 'number') {
            key = String(keyToken.value);
            this.next();
          } else {
            this.error('Invalid object pattern key', keyToken);
          }
          if (BLOCKED_NAMES.has(key)) this.error('Invalid object pattern key', keyToken);
          if (this.match('punct', ':')) {
            const value = this.parseBindingElement();
            properties.push({ key, pattern: value, line: keyToken.line, column: keyToken.column });
          } else {
            if (!isValidBindingName(key)) this.error('Invalid shorthand binding', keyToken);
            let value = this.make('Identifier', { name: key }, keyToken);
            if (this.match('punct', '=')) {
              const right = this.parseAssignment();
              value = this.make('AssignmentPattern', { left: value, right }, keyToken);
            }
            properties.push({ key, pattern: value, line: keyToken.line, column: keyToken.column });
          }
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', '}', "Expected '}'");
        return this.make('ObjectPattern', { properties }, token);
      }
      this.error('Expected binding pattern', token);
    } finally {
      this.leave();
    }
  }

  parseParamList() {
    const open = this.expect('punct', '(');
    const params = [];
    while (!this.check('punct', ')')) {
      if (this.check('eof')) this.error("Expected ')'", open);
      const start = this.peek();
      if (this.match('punct', '...')) {
        const pattern = this.parsePattern();
        params.push(this.make('Param', { pattern, default: null, rest: true }, start));
        if (!this.check('punct', ')')) this.error('Rest parameter must be last');
        break;
      }
      const pattern = this.parsePattern();
      let defaultValue = null;
      if (this.match('punct', '=')) defaultValue = this.parseAssignment();
      params.push(this.make('Param', { pattern, default: defaultValue, rest: false }, start));
      if (!this.match('punct', ',')) break;
    }
    this.expect('punct', ')', "Expected ')'");
    return params;
  }

  parseFunctionDeclaration() {
    const start = this.next();
    if (this.check('punct', '*')) this.unsupported('generator function', this.peek());
    const nameToken = this.expect('name', undefined, 'Function name is required');
    if (!isValidBindingName(nameToken.value)) this.error('Invalid function name', nameToken);
    const params = this.parseParamList();
    const body = this.parseFunctionBody();
    return this.make('FunctionDeclaration', { name: nameToken.value, params, body }, start);
  }

  parseFunctionExpression() {
    const start = this.next();
    if (this.check('punct', '*')) this.unsupported('generator function', this.peek());
    let name = null;
    if (this.check('name') && !this.check('punct', '(')) {
      const nameToken = this.next();
      if (!isValidBindingName(nameToken.value)) this.error('Invalid function name', nameToken);
      name = nameToken.value;
    }
    const params = this.parseParamList();
    const body = this.parseFunctionBody();
    return this.make('FunctionExpression', { name, params, body }, start);
  }

  parseIfStatement() {
    const start = this.next();
    this.expect('punct', '(');
    const test = this.parseExpression();
    this.expect('punct', ')');
    const consequent = this.parseStatement();
    let alternate = null;
    if (this.matchName('else')) alternate = this.parseStatement();
    return this.make('IfStatement', { test, consequent, alternate }, start);
  }

  parseForStatement() {
    const start = this.next();
    this.expect('punct', '(');
    if (this.match('punct', ';')) {
      let test = null;
      if (!this.check('punct', ';')) test = this.parseExpression();
      this.expect('punct', ';');
      let update = null;
      if (!this.check('punct', ')')) update = this.parseExpression();
      this.expect('punct', ')');
      const body = this.parseLoopBody();
      return this.make('ForStatement', { init: null, test, update, body }, start);
    }
    if (this.checkName('let') || this.checkName('const') || this.checkName('var')) {
      const kindToken = this.next();
      const pattern = this.parsePattern();
      if (this.checkName('of') || this.checkName('in')) {
        const isOf = this.checkName('of');
        this.next();
        this.noIn += 1;
        let right;
        try {
          right = this.parseAssignment();
        } finally {
          this.noIn -= 1;
        }
        this.expect('punct', ')');
        const body = this.parseLoopBody();
        const declaration = this.make('VariableDeclaration', {
          kind: kindToken.value,
          declarations: [{ pattern, init: null }],
        }, kindToken);
        return this.make(isOf ? 'ForOfStatement' : 'ForInStatement', { left: declaration, right, body }, start);
      }
      const declarations = [];
      let init = null;
      if (this.match('punct', '=')) init = this.parseAssignment();
      else if (kindToken.value === 'const') this.error('Missing initializer in const declaration', kindToken);
      declarations.push({ pattern, init });
      while (this.match('punct', ',')) {
        const nextPattern = this.parsePattern();
        let nextInit = null;
        if (this.match('punct', '=')) nextInit = this.parseAssignment();
        else if (kindToken.value === 'const') this.error('Missing initializer in const declaration', kindToken);
        declarations.push({ pattern: nextPattern, init: nextInit });
      }
      this.expect('punct', ';');
      const declaration = this.make('VariableDeclaration', { kind: kindToken.value, declarations }, kindToken);
      let test = null;
      if (!this.check('punct', ';')) test = this.parseExpression();
      this.expect('punct', ';');
      let update = null;
      if (!this.check('punct', ')')) update = this.parseExpression();
      this.expect('punct', ')');
      const body = this.parseLoopBody();
      return this.make('ForStatement', { init: declaration, test, update, body }, start);
    }
    this.noIn += 1;
    let first;
    try {
      first = this.parseExpression();
    } finally {
      this.noIn -= 1;
    }
    if (this.checkName('of') || this.checkName('in')) {
      const isOf = this.checkName('of');
      this.next();
      this.noIn += 1;
      let right;
      try {
        right = this.parseAssignment();
      } finally {
        this.noIn -= 1;
      }
      this.expect('punct', ')');
      const body = this.parseLoopBody();
      return this.make(isOf ? 'ForOfStatement' : 'ForInStatement', { left: first, right, body }, start);
    }
    this.expect('punct', ';');
    let test = null;
    if (!this.check('punct', ';')) test = this.parseExpression();
    this.expect('punct', ';');
    let update = null;
    if (!this.check('punct', ')')) update = this.parseExpression();
    this.expect('punct', ')');
    const body = this.parseLoopBody();
    return this.make('ForStatement', { init: first, test, update, body }, start);
  }

  parseWhileStatement() {
    const start = this.next();
    this.expect('punct', '(');
    const test = this.parseExpression();
    this.expect('punct', ')');
    const body = this.parseLoopBody();
    return this.make('WhileStatement', { test, body }, start);
  }

  parseDoWhileStatement() {
    const start = this.next();
    const body = this.parseLoopBody();
    if (!this.matchName('while')) this.error("Expected 'while' after do");
    this.expect('punct', '(');
    const test = this.parseExpression();
    this.expect('punct', ')');
    this.consumeSemicolon();
    return this.make('DoWhileStatement', { body, test }, start);
  }

  parseReturnStatement() {
    const start = this.next();
    let argument = null;
    const next = this.peek();
    const sameLine = next.line === start.line;
    if (sameLine && !(next.type === 'punct' && (next.value === ';' || next.value === '}')) && next.type !== 'eof') {
      argument = this.parseExpression();
    }
    this.consumeSemicolon();
    return this.make('ReturnStatement', { argument }, start);
  }

  parseBreakContinue(kind) {
    const start = this.next();
    const next = this.peek();
    if (next.type === 'name' && next.line === start.line) this.unsupported('labeled statements');
    if (this.loopDepth <= 0) this.error('Illegal ' + kind + ' statement', start);
    this.consumeSemicolon();
    return this.make(kind === 'break' ? 'BreakStatement' : 'ContinueStatement', {}, start);
  }

  parseThrowStatement() {
    const start = this.next();
    const next = this.peek();
    if (next.line !== start.line || next.type === 'eof' || (next.type === 'punct' && (next.value === ';' || next.value === '}'))) {
      this.error('Illegal newline after throw', start);
    }
    const argument = this.parseExpression();
    this.consumeSemicolon();
    return this.make('ThrowStatement', { argument }, start);
  }

  parseTryStatement() {
    const start = this.next();
    const block = this.parseBlock();
    let handler = null;
    let finalizer = null;
    if (this.matchName('catch')) {
      let param = null;
      if (this.match('punct', '(')) {
        param = this.parsePattern();
        this.expect('punct', ')');
      }
      const body = this.parseBlock();
      handler = { param, body };
    }
    if (this.matchName('finally')) finalizer = this.parseBlock();
    if (!handler && !finalizer) this.error("Missing catch or finally after try", start);
    return this.make('TryStatement', { block, handler, finalizer }, start);
  }

  parseExpression() {
    const start = this.peek();
    const first = this.parseAssignment();
    if (!this.match('punct', ',')) return first;
    const expressions = [first];
    do {
      expressions.push(this.parseAssignment());
    } while (this.match('punct', ','));
    return this.make('SequenceExpression', { expressions }, start);
  }

  parseAssignment() {
    this.enter();
    try {
      const start = this.peek();
      if (start.type === 'name' && isValidBindingName(start.value) && this.peek(1).type === 'punct' && this.peek(1).value === '=>') {
        this.next();
        this.next();
        const pattern = this.make('Identifier', { name: start.value }, start);
        const params = [this.make('Param', { pattern, default: null, rest: false }, start)];
        return this.parseArrowBody(start, params);
      }
      if (start.type === 'punct' && start.value === '(') {
        const attempted = this.tryArrowParams();
        if (attempted) {
          return this.parseArrowBody(start, attempted.params);
        }
      }
      const left = this.parseConditional();
      const opToken = this.peek();
      if (opToken.type === 'punct' && ASSIGNMENT_OPS.has(opToken.value)) {
        if (!this.isAssignable(left)) this.error('Invalid assignment target', opToken);
        this.next();
        const right = this.parseAssignment();
        return this.make('AssignmentExpression', { operator: opToken.value, left, right }, opToken);
      }
      return left;
    } finally {
      this.leave();
    }
  }

  isAssignable(node) {
    if (node.type === 'Identifier') return true;
    if (node.type === 'MemberExpression') return !node.optional;
    return false;
  }

  tryArrowParams() {
    const saveIndex = this.i;
    const saveNodes = this.nodeCount;
    const saveDepth = this.depth;
    try {
      this.next();
      const params = [];
      while (!this.check('punct', ')')) {
        const start = this.peek();
        if (this.match('punct', '...')) {
          const pattern = this.parsePattern();
          params.push(this.make('Param', { pattern, default: null, rest: true }, start));
          if (!this.check('punct', ')')) throw new JsSyntaxError('not arrow', 1, 1);
          break;
        }
        const pattern = this.parsePattern();
        let defaultValue = null;
        if (this.match('punct', '=')) defaultValue = this.parseAssignment();
        params.push(this.make('Param', { pattern, default: defaultValue, rest: false }, start));
        if (!this.match('punct', ',')) break;
      }
      if (!this.check('punct', ')')) throw new JsSyntaxError('not arrow', 1, 1);
      this.next();
      if (!this.check('punct', '=>')) throw new JsSyntaxError('not arrow', 1, 1);
      this.next();
      return { params };
    } catch (error) {
      if (error instanceof JsSyntaxError && (error.code === 'syntax_error' || error.message === 'not arrow')) {
        this.i = saveIndex;
        this.nodeCount = saveNodes;
        this.depth = saveDepth;
        return null;
      }
      throw error;
    }
  }

  parseArrowBody(start, params) {
    let body;
    let expression = false;
    if (this.check('punct', '{')) {
      body = this.parseFunctionBody();
    } else {
      body = this.parseAssignment();
      expression = true;
    }
    return this.make('ArrowFunction', { params, body, expression }, start);
  }

  parseConditional() {
    const test = this.parseBinary(1);
    if (!this.match('punct', '?')) return test;
    const consequent = this.parseAssignment();
    this.expect('punct', ':');
    const alternate = this.parseAssignment();
    return this.make('ConditionalExpression', { test, consequent, alternate }, test);
  }

  peekBinaryOp() {
    const token = this.peek();
    if (token.type === 'punct' && BINARY_PRECEDENCE.has(token.value)) return token.value;
    if (token.type === 'name' && token.value === 'in' && this.noIn === 0) return 'in';
    return null;
  }

  parseBinary(minPrecedence) {
    this.enter();
    try {
      return this.parseBinaryBody(minPrecedence);
    } finally {
      this.leave();
    }
  }

  parseBinaryBody(minPrecedence) {
    let left = this.parseUnary();
    for (;;) {
      const op = this.peekBinaryOp();
      if (!op) break;
      const precedence = BINARY_PRECEDENCE.get(op);
      if (precedence < minPrecedence) break;
      const opToken = this.next();
      const nextMin = op === '**' ? precedence : precedence + 1;
      const right = this.parseBinary(nextMin);
      if (op === '&&' || op === '||' || op === '??') {
        left = this.make('LogicalExpression', { operator: op, left, right }, opToken);
      } else {
        left = this.make('BinaryExpression', { operator: op, left, right }, opToken);
      }
    }
    return left;
  }

  parseUnary() {
    this.enter();
    try {
      return this.parseUnaryBody();
    } finally {
      this.leave();
    }
  }

  parseUnaryBody() {
    const token = this.peek();
    if (token.type === 'punct' && (token.value === '-' || token.value === '+' || token.value === '!' || token.value === '~')) {
      this.next();
      const argument = this.parseUnary();
      return this.make('UnaryExpression', { operator: token.value, argument }, token);
    }
    if (this.ptc && token.type === 'name' && token.value === 'await') {
      this.next();
      return this.make('UnaryExpression', { operator: 'await', argument: this.parseUnary() }, token);
    }
    if (token.type === 'name' && (token.value === 'typeof' || token.value === 'void')) {
      this.next();
      const argument = this.parseUnary();
      return this.make('UnaryExpression', { operator: token.value, argument }, token);
    }
    if (token.type === 'punct' && (token.value === '++' || token.value === '--')) {
      this.next();
      const argument = this.parseUnary();
      if (!this.isAssignable(argument)) this.error('Invalid update target', token);
      return this.make('UpdateExpression', { operator: token.value, argument, prefix: true }, token);
    }
    if (token.type === 'name' && UNSUPPORTED_WORDS.has(token.value)) {
      this.unsupported("keyword '" + token.value + "'", token);
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let expr = this.parsePrimary();
    for (;;) {
      const token = this.peek();
      if (token.type === 'punct' && token.value === '.') {
        this.next();
        const nameToken = this.expect('name', undefined, 'Expected property name');
        expr = this.make('MemberExpression', { object: expr, property: nameToken.value, computed: false, optional: false }, token);
        continue;
      }
      if (token.type === 'punct' && token.value === '?.') {
        this.next();
        if (this.check('punct', '[')) {
          this.next();
          const property = this.parseExpression();
          this.expect('punct', ']');
          expr = this.make('MemberExpression', { object: expr, property, computed: true, optional: true }, token);
          continue;
        }
        if (this.check('punct', '(')) {
          const args = this.parseArguments();
          expr = this.make('CallExpression', { callee: expr, arguments: args, optional: true }, token);
          continue;
        }
        const nameToken = this.expect('name', undefined, 'Expected property name after optional chain');
        expr = this.make('MemberExpression', { object: expr, property: nameToken.value, computed: false, optional: true }, token);
        continue;
      }
      if (token.type === 'punct' && token.value === '[') {
        this.next();
        const property = this.parseExpression();
        this.expect('punct', ']');
        expr = this.make('MemberExpression', { object: expr, property, computed: true, optional: false }, token);
        continue;
      }
      if (token.type === 'punct' && token.value === '(') {
        const args = this.parseArguments();
        expr = this.make('CallExpression', { callee: expr, arguments: args, optional: false }, token);
        continue;
      }
      if (token.type === 'punct' && (token.value === '++' || token.value === '--')) {
        const prev = this.tokens[this.i - 1];
        if (prev && token.line > prev.line) break;
        if (!this.isAssignable(expr)) break;
        this.next();
        expr = this.make('UpdateExpression', { operator: token.value, argument: expr, prefix: false }, token);
        continue;
      }
      break;
    }
    return expr;
  }

  parseArguments() {
    const open = this.expect('punct', '(');
    const args = [];
    while (!this.check('punct', ')')) {
      if (this.check('eof')) this.error("Expected ')'", open);
      if (this.match('punct', '...')) {
        const argument = this.parseAssignment();
        args.push(this.make('SpreadElement', { argument }, open));
      } else {
        args.push(this.parseAssignment());
      }
      if (!this.match('punct', ',')) break;
    }
    this.expect('punct', ')', "Expected ')'");
    return args;
  }

  parsePrimary() {
    this.enter();
    try {
      const token = this.peek();
      if (token.type === 'number' || token.type === 'string') {
        this.next();
        return this.make('Literal', { value: token.value }, token);
      }
      if (token.type === 'template') {
        this.next();
        const expressions = [];
        for (const part of token.expressions) {
          const nested = new Tokenizer(part.source, part.line, part.column).tokenize();
          const parser = new Parser(nested, { ptc:this.ptc, maxNodes: this.maxNodes - this.nodeCount, maxDepth: this.maxDepth });
          const expression = parser.parseExpression();
          if (!parser.check('eof')) parser.error('Unexpected token in template expression');
          this.nodeCount += parser.nodeCount;
          if (this.nodeCount > this.maxNodes) this.error('Script is too complex', token, 'script_limit');
          expressions.push(expression);
        }
        return this.make('TemplateLiteral', { quasis: token.quasis, expressions }, token);
      }
      if (token.type === 'name') {
        if (token.value === 'true' || token.value === 'false') {
          this.next();
          return this.make('Literal', { value: token.value === 'true' }, token);
        }
        if (token.value === 'null') {
          this.next();
          return this.make('Literal', { value: null }, token);
        }
        if (token.value === 'function') return this.parseFunctionExpression();
        if (UNSUPPORTED_WORDS.has(token.value)) this.unsupported("keyword '" + token.value + "'", token);
        if (KEYWORDS.has(token.value) && token.value !== 'undefined') this.error("Unexpected '" + token.value + "'", token);
        if (token.value === 'undefined') {
          this.next();
          return this.make('Identifier', { name: 'undefined' }, token);
        }
        this.next();
        return this.make('Identifier', { name: token.value }, token);
      }
      if (token.type === 'punct' && token.value === '(') {
        this.next();
        const expr = this.parseExpression();
        this.expect('punct', ')');
        return expr;
      }
      if (token.type === 'punct' && token.value === '[') {
        this.next();
        const elements = [];
        while (!this.check('punct', ']')) {
          if (this.check('eof')) this.error("Expected ']'", token);
          if (this.match('punct', ',')) {
            elements.push(null);
            continue;
          }
          if (this.match('punct', '...')) {
            const argument = this.parseAssignment();
            elements.push(this.make('SpreadElement', { argument }, token));
          } else {
            elements.push(this.parseAssignment());
          }
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', ']', "Expected ']'");
        return this.make('ArrayExpression', { elements }, token);
      }
      if (token.type === 'punct' && token.value === '{') {
        this.next();
        const properties = [];
        while (!this.check('punct', '}')) {
          if (this.check('eof')) this.error("Expected '}'", token);
          if (this.match('punct', '...')) {
            const argument = this.parseAssignment();
            properties.push(this.make('SpreadProperty', { argument }, token));
            if (!this.match('punct', ',')) break;
            continue;
          }
          const keyToken = this.peek();
          let key;
          let computed = false;
          let keyExpr = null;
          if (keyToken.type === 'punct' && keyToken.value === '[') {
            this.next();
            keyExpr = this.parseAssignment();
            this.expect('punct', ']');
            computed = true;
          } else if (keyToken.type === 'name' || keyToken.type === 'string' || keyToken.type === 'number') {
            key = keyToken.type === 'number' ? String(keyToken.value) : keyToken.value;
            this.next();
          } else {
            this.error('Invalid object literal key', keyToken);
          }
          if (!computed && BLOCKED_NAMES.has(key)) this.error('Invalid object literal key', keyToken);
          if (this.match('punct', ':')) {
            const value = this.parseAssignment();
            properties.push(this.make('Property', { key, keyExpr, computed, value }, keyToken));
          } else if (!computed && keyToken.type === 'name' && isValidBindingName(key)) {
            const value = this.make('Identifier', { name: key }, keyToken);
            properties.push(this.make('Property', { key, keyExpr: null, computed: false, value }, keyToken));
          } else {
            this.error('Expected property value', keyToken);
          }
          if (!this.match('punct', ',')) break;
        }
        this.expect('punct', '}', "Expected '}'");
        return this.make('ObjectExpression', { properties }, token);
      }
      if (token.type === 'eof') this.error('Unexpected end of script', token);
      this.error('Unexpected token', token);
    } finally {
      this.leave();
    }
  }
}

function assertAstDepth(program, maxDepth) {
  const stack = [{ value: program, depth: 0 }];
  while (stack.length) {
    const item = stack.pop();
    const value = item.value;
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        stack.push({ value: value[index], depth: item.depth });
      }
      continue;
    }
    if (typeof value.type !== 'string') continue;
    const next = item.depth + 1;
    if (next > maxDepth) {
      throw new JsSyntaxError('Script is too complex', value.line ?? 1, value.column ?? 1, 'script_limit');
    }
    for (const key of Object.keys(value)) {
      if (key === 'type' || key === 'line' || key === 'column') continue;
      stack.push({ value: value[key], depth: next });
    }
  }
}

export function parseJavaScript(source, options = {}) {
  if (typeof source !== 'string') {
    throw new JsSyntaxError('Script must be a string', 1, 1, 'syntax_error');
  }
  if (Buffer.byteLength(source, 'utf8') > (options.maxBytes ?? 65536)) {
    throw new JsSyntaxError('Script is too large', 1, 1, 'script_limit');
  }
  let parser;
  let program;
  try {
    const tokens = new Tokenizer(source).tokenize();
    parser = new Parser(tokens, options);
    program = parser.parseProgram();
    if (!parser.check('eof')) parser.error('Unexpected token', parser.peek());
  } catch (error) {
    if (error instanceof JsSyntaxError) throw error;
    if (error instanceof RangeError) {
      throw new JsSyntaxError('Script is too complex', 1, 1, 'script_limit');
    }
    throw error;
  }
  assertAstDepth(program, parser.maxDepth);
  return program;
}
