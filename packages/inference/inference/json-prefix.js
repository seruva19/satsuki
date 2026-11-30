const WHITESPACE = /[\u0009\u000a\u000d\u0020]/;
const HEX = /^[0-9a-fA-F]$/;

function isWhitespace(char) {
  return WHITESPACE.test(char);
}

function isValueBoundary(char) {
  return isWhitespace(char) || char === "," || char === "]" || char === "}";
}

/**
 * Classify text as a prefix of exactly one JSON object.
 *
 * `valid` means that appending characters could still produce a valid root
 * object. `complete` means the text already contains one complete object and
 * only optional trailing JSON whitespace. No input is repaired or fabricated.
 */
export function isJsonObjectPrefix(text, { maxDepth = 64 } = {}) {
  if (typeof text !== "string") {
    throw new TypeError("text must be a string");
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new RangeError("maxDepth must be a positive integer");
  }

  const stack = [];
  let started = false;
  let complete = false;
  let token = null;

  const invalid = () => ({ valid: false, complete: false });

  function finishValue() {
    if (stack.length === 0) {
      complete = true;
      return;
    }
    stack[stack.length - 1].state = "commaOrEnd";
  }

  function pushContainer(type) {
    if (stack.length >= maxDepth) return false;
    stack.push({
      type,
      state: type === "object" ? "keyOrEnd" : "valueOrEnd",
    });
    return true;
  }

  function startValue(char) {
    if (char === "{") return pushContainer("object");
    if (char === "[") return pushContainer("array");
    if (char === '"') {
      token = { type: "string", role: "value", escape: false, unicode: 0 };
      return true;
    }
    if (char === "t" || char === "f" || char === "n") {
      const target = char === "t" ? "true" : char === "f" ? "false" : "null";
      token = { type: "literal", target, index: 1 };
      return true;
    }
    if (char === "-") {
      token = { type: "number", state: "minus" };
      return true;
    }
    if (char === "0") {
      token = { type: "number", state: "zero" };
      return true;
    }
    if (char >= "1" && char <= "9") {
      token = { type: "number", state: "int" };
      return true;
    }
    return false;
  }

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (token?.type === "string") {
      if (token.unicode > 0) {
        if (!HEX.test(char)) return invalid();
        token.unicode -= 1;
        continue;
      }
      if (token.escape) {
        token.escape = false;
        if (char === "u") token.unicode = 4;
        else if (!'"\\/bfnrt'.includes(char)) return invalid();
        continue;
      }
      if (char === "\\") {
        token.escape = true;
        continue;
      }
      if (char === '"') {
        const role = token.role;
        token = null;
        if (role === "key") stack[stack.length - 1].state = "colon";
        else finishValue();
        continue;
      }
      if (char.charCodeAt(0) <= 0x1f) return invalid();
      continue;
    }

    if (token?.type === "literal") {
      if (token.index < token.target.length) {
        if (char !== token.target[token.index]) return invalid();
        token.index += 1;
        continue;
      }
      if (!isValueBoundary(char)) return invalid();
      token = null;
      finishValue();
      i -= 1;
      continue;
    }

    if (token?.type === "number") {
      const state = token.state;
      if (state === "minus") {
        if (char === "0") token.state = "zero";
        else if (char >= "1" && char <= "9") token.state = "int";
        else return invalid();
        continue;
      }
      if (state === "zero") {
        if (char === ".") token.state = "dot";
        else if (char === "e" || char === "E") token.state = "exp";
        else if (isValueBoundary(char)) {
          token = null;
          finishValue();
          i -= 1;
        } else return invalid();
        continue;
      }
      if (state === "int") {
        if (char >= "0" && char <= "9") continue;
        if (char === ".") token.state = "dot";
        else if (char === "e" || char === "E") token.state = "exp";
        else if (isValueBoundary(char)) {
          token = null;
          finishValue();
          i -= 1;
        } else return invalid();
        continue;
      }
      if (state === "dot") {
        if (char >= "0" && char <= "9") token.state = "frac";
        else return invalid();
        continue;
      }
      if (state === "frac") {
        if (char >= "0" && char <= "9") continue;
        if (char === "e" || char === "E") token.state = "exp";
        else if (isValueBoundary(char)) {
          token = null;
          finishValue();
          i -= 1;
        } else return invalid();
        continue;
      }
      if (state === "exp") {
        if (char === "+" || char === "-") token.state = "expSign";
        else if (char >= "0" && char <= "9") token.state = "expDigits";
        else return invalid();
        continue;
      }
      if (state === "expSign") {
        if (char >= "0" && char <= "9") token.state = "expDigits";
        else return invalid();
        continue;
      }
      if (state === "expDigits") {
        if (char >= "0" && char <= "9") continue;
        if (isValueBoundary(char)) {
          token = null;
          finishValue();
          i -= 1;
        } else return invalid();
        continue;
      }
    }

    if (complete) {
      if (!isWhitespace(char)) return invalid();
      continue;
    }

    if (!started) {
      if (isWhitespace(char)) continue;
      if (char !== "{") return invalid();
      started = true;
      if (!pushContainer("object")) return invalid();
      continue;
    }

    if (isWhitespace(char)) continue;
    const frame = stack[stack.length - 1];

    if (frame.type === "object") {
      if (frame.state === "keyOrEnd") {
        if (char === "}") {
          stack.pop();
          finishValue();
        } else if (char === '"') {
          token = { type: "string", role: "key", escape: false, unicode: 0 };
        } else return invalid();
      } else if (frame.state === "key") {
        if (char !== '"') return invalid();
        token = { type: "string", role: "key", escape: false, unicode: 0 };
      } else if (frame.state === "colon") {
        if (char !== ":") return invalid();
        frame.state = "value";
      } else if (frame.state === "value") {
        if (!startValue(char)) return invalid();
      } else if (frame.state === "commaOrEnd") {
        if (char === ",") frame.state = "key";
        else if (char === "}") {
          stack.pop();
          finishValue();
        } else return invalid();
      }
    } else if (frame.state === "valueOrEnd") {
      if (char === "]") {
        stack.pop();
        finishValue();
      } else if (!startValue(char)) return invalid();
    } else if (frame.state === "value") {
      if (!startValue(char)) return invalid();
    } else if (frame.state === "commaOrEnd") {
      if (char === ",") frame.state = "value";
      else if (char === "]") {
        stack.pop();
        finishValue();
      } else return invalid();
    }
  }

  return { valid: true, complete };
}

/**
 * Streaming pushdown automaton for incremental JSON validation.
 * Allows O(1) character-by-character or chunk-by-chunk prefix checking
 * without re-parsing previously verified characters.
 */
export class IncrementalJsonParser {
  constructor(maxDepth = 64) {
    this.maxDepth = maxDepth;
    this.stack = [];
    this.started = false;
    this.complete = false;
    this.token = null;
    this.valid = true;
  }

  clone() {
    const copy = new IncrementalJsonParser(this.maxDepth);
    copy.started = this.started;
    copy.complete = this.complete;
    copy.valid = this.valid;
    copy.token = this.token ? { ...this.token } : null;
    copy.stack = this.stack.map((frame) => ({ ...frame }));
    return copy;
  }

  feedChar(char) {
    if (!this.valid) return false;

    const invalid = () => {
      this.valid = false;
      return false;
    };

    const finishValue = () => {
      if (this.stack.length === 0) {
        this.complete = true;
        return;
      }
      this.stack[this.stack.length - 1].state = 'commaOrEnd';
    };

    const pushContainer = (type) => {
      if (this.stack.length >= this.maxDepth) return false;
      this.stack.push({
        type,
        state: type === 'object' ? 'keyOrEnd' : 'valueOrEnd',
      });
      return true;
    };

    const startValue = (c) => {
      if (c === '{') return pushContainer('object');
      if (c === '[') return pushContainer('array');
      if (c === '"') {
        this.token = { type: 'string', role: 'value', escape: false, unicode: 0 };
        return true;
      }
      if (c === 't' || c === 'f' || c === 'n') {
        const target = c === 't' ? 'true' : c === 'f' ? 'false' : 'null';
        this.token = { type: 'literal', target, index: 1 };
        return true;
      }
      if (c === '-') {
        this.token = { type: 'number', state: 'minus' };
        return true;
      }
      if (c === '0') {
        this.token = { type: 'number', state: 'zero' };
        return true;
      }
      if (c >= '1' && c <= '9') {
        this.token = { type: 'number', state: 'int' };
        return true;
      }
      return false;
    };

    if (this.token?.type === 'string') {
      if (this.token.unicode > 0) {
        if (!HEX.test(char)) return invalid();
        this.token.unicode -= 1;
        return true;
      }
      if (this.token.escape) {
        this.token.escape = false;
        if (char === 'u') this.token.unicode = 4;
        else if (!'"\\/bfnrt'.includes(char)) return invalid();
        return true;
      }
      if (char === '\\') {
        this.token.escape = true;
        return true;
      }
      if (char === '"') {
        const role = this.token.role;
        this.token = null;
        if (role === 'key') {
          this.stack[this.stack.length - 1].state = 'colon';
        } else {
          finishValue();
        }
        return true;
      }
      if (char.charCodeAt(0) <= 0x1f) return invalid();
      return true;
    }

    if (this.token?.type === 'literal') {
      if (this.token.index < this.token.target.length) {
        if (char !== this.token.target[this.token.index]) return invalid();
        this.token.index += 1;
        return true;
      }
      if (!isValueBoundary(char)) return invalid();
      this.token = null;
      finishValue();
      return this.feedChar(char);
    }

    if (this.token?.type === 'number') {
      const state = this.token.state;
      if (state === 'minus') {
        if (char === '0') this.token.state = 'zero';
        else if (char >= '1' && char <= '9') this.token.state = 'int';
        else return invalid();
        return true;
      }
      if (state === 'zero') {
        if (char === '.') this.token.state = 'dot';
        else if (char === 'e' || char === 'E') this.token.state = 'exp';
        else if (isValueBoundary(char)) {
          this.token = null;
          finishValue();
          return this.feedChar(char);
        } else return invalid();
        return true;
      }
      if (state === 'int') {
        if (char >= '0' && char <= '9') return true;
        if (char === '.') this.token.state = 'dot';
        else if (char === 'e' || char === 'E') this.token.state = 'exp';
        else if (isValueBoundary(char)) {
          this.token = null;
          finishValue();
          return this.feedChar(char);
        } else return invalid();
        return true;
      }
      if (state === 'dot') {
        if (char >= '0' && char <= '9') this.token.state = 'frac';
        else return invalid();
        return true;
      }
      if (state === 'frac') {
        if (char >= '0' && char <= '9') return true;
        if (char === 'e' || char === 'E') this.token.state = 'exp';
        else if (isValueBoundary(char)) {
          this.token = null;
          finishValue();
          return this.feedChar(char);
        } else return invalid();
        return true;
      }
      if (state === 'exp') {
        if (char === '+' || char === '-') this.token.state = 'expSign';
        else if (char >= '0' && char <= '9') this.token.state = 'expDigits';
        else return invalid();
        return true;
      }
      if (state === 'expSign') {
        if (char >= '0' && char <= '9') this.token.state = 'expDigits';
        else return invalid();
        return true;
      }
      if (state === 'expDigits') {
        if (char >= '0' && char <= '9') return true;
        if (isValueBoundary(char)) {
          this.token = null;
          finishValue();
          return this.feedChar(char);
        } else return invalid();
        return true;
      }
    }

    if (this.complete) {
      if (!isWhitespace(char)) return invalid();
      return true;
    }

    if (!this.started) {
      if (isWhitespace(char)) return true;
      if (char !== '{') return invalid();
      this.started = true;
      if (!pushContainer('object')) return invalid();
      return true;
    }

    if (isWhitespace(char)) return true;

    const frame = this.stack[this.stack.length - 1];
    if (!frame) return invalid();

    if (frame.type === 'object') {
      if (frame.state === 'keyOrEnd') {
        if (char === '}') {
          this.stack.pop();
          finishValue();
        } else if (char === '"') {
          this.token = { type: 'string', role: 'key', escape: false, unicode: 0 };
        } else return invalid();
      } else if (frame.state === 'key') {
        if (char !== '"') return invalid();
        this.token = { type: 'string', role: 'key', escape: false, unicode: 0 };
      } else if (frame.state === 'colon') {
        if (char !== ':') return invalid();
        frame.state = 'value';
      } else if (frame.state === 'value') {
        if (!startValue(char)) return invalid();
      } else if (frame.state === 'commaOrEnd') {
        if (char === ',') frame.state = 'key';
        else if (char === '}') {
          this.stack.pop();
          finishValue();
        } else return invalid();
      }
    } else if (frame.state === 'valueOrEnd') {
      if (char === ']') {
        this.stack.pop();
        finishValue();
      } else if (!startValue(char)) return invalid();
    } else if (frame.state === 'value') {
      if (!startValue(char)) return invalid();
    } else if (frame.state === 'commaOrEnd') {
      if (char === ',') frame.state = 'value';
      else if (char === ']') {
        this.stack.pop();
        finishValue();
      } else return invalid();
    }

    return true;
  }

  feed(str) {
    for (let i = 0; i < str.length; i += 1) {
      if (!this.feedChar(str[i])) return false;
    }
    return this.valid;
  }
}

