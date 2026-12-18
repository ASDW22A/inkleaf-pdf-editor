var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../inkpdf/node_modules/bidi-js/dist/bidi.js
var require_bidi = __commonJS({
  "../inkpdf/node_modules/bidi-js/dist/bidi.js"(exports, module) {
    (function(global, factory) {
      typeof exports === "object" && typeof module !== "undefined" ? module.exports = factory() : typeof define === "function" && define.amd ? define(factory) : (global = typeof globalThis !== "undefined" ? globalThis : global || self, global.bidi_js = factory());
    })(exports, (function() {
      "use strict";
      function bidiFactory2() {
        var bidi2 = (function(exports2) {
          var DATA = {
            "R": "13k,1a,2,3,3,2+1j,ch+16,a+1,5+2,2+n,5,a,4,6+16,4+3,h+1b,4mo,179q,2+9,2+11,2i9+7y,2+68,4,3+4,5+13,4+3,2+4k,3+29,8+cf,1t+7z,w+17,3+3m,1t+3z,16o1+5r,8+30,8+mc,29+1r,29+4v,75+73",
            "EN": "1c+9,3d+1,6,187+9,513,4+5,7+9,sf+j,175h+9,qw+q,161f+1d,4xt+a,25i+9",
            "ES": "17,2,6dp+1,f+1,av,16vr,mx+1,4o,2",
            "ET": "z+2,3h+3,b+1,ym,3e+1,2o,p4+1,8,6u,7c,g6,1wc,1n9+4,30+1b,2n,6d,qhx+1,h0m,a+1,49+2,63+1,4+1,6bb+3,12jj",
            "AN": "16o+5,2j+9,2+1,35,ed,1ff2+9,87+u",
            "CS": "18,2+1,b,2u,12k,55v,l,17v0,2,3,53,2+1,b",
            "B": "a,3,f+2,2v,690",
            "S": "9,2,k",
            "WS": "c,k,4f4,1vk+a,u,1j,335",
            "ON": "x+1,4+4,h+5,r+5,r+3,z,5+3,2+1,2+1,5,2+2,3+4,o,w,ci+1,8+d,3+d,6+8,2+g,39+1,9,6+1,2,33,b8,3+1,3c+1,7+1,5r,b,7h+3,sa+5,2,3i+6,jg+3,ur+9,2v,ij+1,9g+9,7+a,8m,4+1,49+x,14u,2+2,c+2,e+2,e+2,e+1,i+n,e+e,2+p,u+2,e+2,36+1,2+3,2+1,b,2+2,6+5,2,2,2,h+1,5+4,6+3,3+f,16+2,5+3l,3+81,1y+p,2+40,q+a,m+13,2r+ch,2+9e,75+hf,3+v,2+2w,6e+5,f+6,75+2a,1a+p,2+2g,d+5x,r+b,6+3,4+o,g,6+1,6+2,2k+1,4,2j,5h+z,1m+1,1e+f,t+2,1f+e,d+3,4o+3,2s+1,w,535+1r,h3l+1i,93+2,2s,b+1,3l+x,2v,4g+3,21+3,kz+1,g5v+1,5a,j+9,n+v,2,3,2+8,2+1,3+2,2,3,46+1,4+4,h+5,r+5,r+a,3h+2,4+6,b+4,78,1r+24,4+c,4,1hb,ey+6,103+j,16j+c,1ux+7,5+g,fsh,jdq+1t,4,57+2e,p1,1m,1m,1m,1m,4kt+1,7j+17,5+2r,d+e,3+e,2+e,2+10,m+4,w,1n+5,1q,4z+5,4b+rb,9+c,4+c,4+37,d+2g,8+b,l+b,5+1j,9+9,7+13,9+t,3+1,27+3c,2+29,2+3q,d+d,3+4,4+2,6+6,a+o,8+6,a+2,e+6,16+42,2+1i",
            "BN": "0+8,6+d,2s+5,2+p,e,4m9,1kt+2,2b+5,5+5,17q9+v,7k,6p+8,6+1,119d+3,440+7,96s+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+1,1ekf+75,6p+2rz,1ben+1,1ekf+1,1ekf+1",
            "NSM": "lc+33,7o+6,7c+18,2,2+1,2+1,2,21+a,1d+k,h,2u+6,3+5,3+1,2+3,10,v+q,2k+a,1n+8,a,p+3,2+8,2+2,2+4,18+2,3c+e,2+v,1k,2,5+7,5,4+6,b+1,u,1n,5+3,9,l+1,r,3+1,1m,5+1,5+1,3+2,4,v+1,4,c+1,1m,5+4,2+1,5,l+1,n+5,2,1n,3,2+3,9,8+1,c+1,v,1q,d,1f,4,1m+2,6+2,2+3,8+1,c+1,u,1n,g+1,l+1,t+1,1m+1,5+3,9,l+1,u,21,8+2,2,2j,3+6,d+7,2r,3+8,c+5,23+1,s,2,2,1k+d,2+4,2+1,6+a,2+z,a,2v+3,2+5,2+1,3+1,q+1,5+2,h+3,e,3+1,7,g,jk+2,qb+2,u+2,u+1,v+1,1t+1,2+6,9,3+a,a,1a+2,3c+1,z,3b+2,5+1,a,7+2,64+1,3,1n,2+6,2,2,3+7,7+9,3,1d+g,1s+3,1d,2+4,2,6,15+8,d+1,x+3,3+1,2+2,1l,2+1,4,2+2,1n+7,3+1,49+2,2+c,2+6,5,7,4+1,5j+1l,2+4,k1+w,2db+2,3y,2p+v,ff+3,30+1,n9x+3,2+9,x+1,29+1,7l,4,5,q+1,6,48+1,r+h,e,13+7,q+a,1b+2,1d,3+3,3+1,14,1w+5,3+1,3+1,d,9,1c,1g,2+2,3+1,6+1,2,17+1,9,6n,3,5,fn5,ki+f,h+f,r2,6b,46+4,1af+2,2+1,6+3,15+2,5,4m+1,fy+3,as+1,4a+a,4x,1j+e,1l+2,1e+3,3+1,1y+2,11+4,2+7,1r,d+1,1h+8,b+3,3,2o+2,3,2+1,7,4h,4+7,m+1,1m+1,4,12+6,4+4,5g+7,3+2,2,o,2d+5,2,5+1,2+1,6n+3,7+1,2+1,s+1,2e+7,3,2+1,2z,2,3+5,2,2u+2,3+3,2+4,78+8,2+1,75+1,2,5,41+3,3+1,5,x+5,3+1,15+5,3+3,9,a+5,3+2,1b+c,2+1,bb+6,2+5,2d+l,3+6,2+1,2+1,3f+5,4,2+1,2+6,2,21+1,4,2,9o+1,f0c+4,1o+6,t5,1s+3,2a,f5l+1,43t+2,i+7,3+6,v+3,45+2,1j0+1i,5+1d,9,f,n+4,2+e,11t+6,2+g,3+6,2+1,2+4,7a+6,c6+3,15t+6,32+6,gzhy+6n",
            "AL": "16w,3,2,e+1b,z+2,2+2s,g+1,8+1,b+m,2+t,s+2i,c+e,4h+f,1d+1e,1bwe+dp,3+3z,x+c,2+1,35+3y,2rm+z,5+7,b+5,dt+l,c+u,17nl+27,1t+27,4x+6n,3+d",
            "LRO": "6ct",
            "RLO": "6cu",
            "LRE": "6cq",
            "RLE": "6cr",
            "PDF": "6cs",
            "LRI": "6ee",
            "RLI": "6ef",
            "FSI": "6eg",
            "PDI": "6eh"
          };
          var TYPES = {};
          var TYPES_TO_NAMES = {};
          TYPES.L = 1;
          TYPES_TO_NAMES[1] = "L";
          Object.keys(DATA).forEach(function(type, i) {
            TYPES[type] = 1 << i + 1;
            TYPES_TO_NAMES[TYPES[type]] = type;
          });
          Object.freeze(TYPES);
          var ISOLATE_INIT_TYPES = TYPES.LRI | TYPES.RLI | TYPES.FSI;
          var STRONG_TYPES = TYPES.L | TYPES.R | TYPES.AL;
          var NEUTRAL_ISOLATE_TYPES = TYPES.B | TYPES.S | TYPES.WS | TYPES.ON | TYPES.FSI | TYPES.LRI | TYPES.RLI | TYPES.PDI;
          var BN_LIKE_TYPES = TYPES.BN | TYPES.RLE | TYPES.LRE | TYPES.RLO | TYPES.LRO | TYPES.PDF;
          var TRAILING_TYPES = TYPES.S | TYPES.WS | TYPES.B | ISOLATE_INIT_TYPES | TYPES.PDI | BN_LIKE_TYPES;
          var map = null;
          function parseData() {
            if (!map) {
              map = /* @__PURE__ */ new Map();
              var start = 0;
              for (var type in DATA) {
                if (DATA.hasOwnProperty(type)) {
                  var segments = DATA[type];
                  var temp = "";
                  var end = void 0;
                  var state = false;
                  var lastCode = 0;
                  for (var i = 0; i <= segments.length + 1; i += 1) {
                    var char = segments[i];
                    if (char !== "," && i !== segments.length) {
                      if (char === "+") {
                        state = true;
                        lastCode = start = lastCode + parseInt(temp, 36);
                        temp = "";
                      } else {
                        temp += char;
                      }
                    } else {
                      if (!state) {
                        lastCode = start = lastCode + parseInt(temp, 36);
                        end = start;
                      } else {
                        end = start + parseInt(temp, 36);
                      }
                      state = false;
                      temp = "";
                      lastCode = end;
                      for (var j = start; j < end + 1; j += 1) {
                        map.set(j, TYPES[type]);
                      }
                    }
                  }
                }
              }
            }
          }
          function getBidiCharType(char) {
            parseData();
            return map.get(char.codePointAt(0)) || TYPES.L;
          }
          function getBidiCharTypeName(char) {
            return TYPES_TO_NAMES[getBidiCharType(char)];
          }
          var data$1 = {
            "pairs": "14>1,1e>2,u>2,2wt>1,1>1,1ge>1,1wp>1,1j>1,f>1,hm>1,1>1,u>1,u6>1,1>1,+5,28>1,w>1,1>1,+3,b8>1,1>1,+3,1>3,-1>-1,3>1,1>1,+2,1s>1,1>1,x>1,th>1,1>1,+2,db>1,1>1,+3,3>1,1>1,+2,14qm>1,1>1,+1,4q>1,1e>2,u>2,2>1,+1",
            "canonical": "6f1>-6dx,6dy>-6dx,6ec>-6ed,6ee>-6ed,6ww>2jj,-2ji>2jj,14r4>-1e7l,1e7m>-1e7l,1e7m>-1e5c,1e5d>-1e5b,1e5c>-14qx,14qy>-14qx,14vn>-1ecg,1ech>-1ecg,1edu>-1ecg,1eci>-1ecg,1eda>-1ecg,1eci>-1ecg,1eci>-168q,168r>-168q,168s>-14ye,14yf>-14ye"
          };
          function parseCharacterMap(encodedString, includeReverse) {
            var radix = 36;
            var lastCode = 0;
            var map2 = /* @__PURE__ */ new Map();
            var reverseMap = includeReverse && /* @__PURE__ */ new Map();
            var prevPair;
            encodedString.split(",").forEach(function visit(entry) {
              if (entry.indexOf("+") !== -1) {
                for (var i = +entry; i--; ) {
                  visit(prevPair);
                }
              } else {
                prevPair = entry;
                var ref = entry.split(">");
                var a = ref[0];
                var b = ref[1];
                a = String.fromCodePoint(lastCode += parseInt(a, radix));
                b = String.fromCodePoint(lastCode += parseInt(b, radix));
                map2.set(a, b);
                includeReverse && reverseMap.set(b, a);
              }
            });
            return { map: map2, reverseMap };
          }
          var openToClose, closeToOpen, canonical;
          function parse$1() {
            if (!openToClose) {
              var ref = parseCharacterMap(data$1.pairs, true);
              var map2 = ref.map;
              var reverseMap = ref.reverseMap;
              openToClose = map2;
              closeToOpen = reverseMap;
              canonical = parseCharacterMap(data$1.canonical, false).map;
            }
          }
          function openingToClosingBracket(char) {
            parse$1();
            return openToClose.get(char) || null;
          }
          function closingToOpeningBracket(char) {
            parse$1();
            return closeToOpen.get(char) || null;
          }
          function getCanonicalBracket(char) {
            parse$1();
            return canonical.get(char) || null;
          }
          var TYPE_L = TYPES.L;
          var TYPE_R = TYPES.R;
          var TYPE_EN = TYPES.EN;
          var TYPE_ES = TYPES.ES;
          var TYPE_ET = TYPES.ET;
          var TYPE_AN = TYPES.AN;
          var TYPE_CS = TYPES.CS;
          var TYPE_B = TYPES.B;
          var TYPE_S = TYPES.S;
          var TYPE_ON = TYPES.ON;
          var TYPE_BN = TYPES.BN;
          var TYPE_NSM = TYPES.NSM;
          var TYPE_AL = TYPES.AL;
          var TYPE_LRO = TYPES.LRO;
          var TYPE_RLO = TYPES.RLO;
          var TYPE_LRE = TYPES.LRE;
          var TYPE_RLE = TYPES.RLE;
          var TYPE_PDF = TYPES.PDF;
          var TYPE_LRI = TYPES.LRI;
          var TYPE_RLI = TYPES.RLI;
          var TYPE_FSI = TYPES.FSI;
          var TYPE_PDI = TYPES.PDI;
          function getEmbeddingLevels(string, baseDirection) {
            var MAX_DEPTH = 125;
            var charTypes = new Uint32Array(string.length);
            for (var i = 0; i < string.length; i++) {
              charTypes[i] = getBidiCharType(string[i]);
            }
            var charTypeCounts = /* @__PURE__ */ new Map();
            function changeCharType(i2, type2) {
              var oldType = charTypes[i2];
              charTypes[i2] = type2;
              charTypeCounts.set(oldType, charTypeCounts.get(oldType) - 1);
              if (oldType & NEUTRAL_ISOLATE_TYPES) {
                charTypeCounts.set(NEUTRAL_ISOLATE_TYPES, charTypeCounts.get(NEUTRAL_ISOLATE_TYPES) - 1);
              }
              charTypeCounts.set(type2, (charTypeCounts.get(type2) || 0) + 1);
              if (type2 & NEUTRAL_ISOLATE_TYPES) {
                charTypeCounts.set(NEUTRAL_ISOLATE_TYPES, (charTypeCounts.get(NEUTRAL_ISOLATE_TYPES) || 0) + 1);
              }
            }
            var embedLevels = new Uint8Array(string.length);
            var isolationPairs = /* @__PURE__ */ new Map();
            var paragraphs = [];
            var paragraph = null;
            for (var i$1 = 0; i$1 < string.length; i$1++) {
              if (!paragraph) {
                paragraphs.push(paragraph = {
                  start: i$1,
                  end: string.length - 1,
                  // 3.3.1 P2-P3: Determine the paragraph level
                  level: baseDirection === "rtl" ? 1 : baseDirection === "ltr" ? 0 : determineAutoEmbedLevel(i$1, false)
                });
              }
              if (charTypes[i$1] & TYPE_B) {
                paragraph.end = i$1;
                paragraph = null;
              }
            }
            var FORMATTING_TYPES = TYPE_RLE | TYPE_LRE | TYPE_RLO | TYPE_LRO | ISOLATE_INIT_TYPES | TYPE_PDI | TYPE_PDF | TYPE_B;
            var nextEven = function(n) {
              return n + (n & 1 ? 1 : 2);
            };
            var nextOdd = function(n) {
              return n + (n & 1 ? 2 : 1);
            };
            for (var paraIdx = 0; paraIdx < paragraphs.length; paraIdx++) {
              paragraph = paragraphs[paraIdx];
              var statusStack = [{
                _level: paragraph.level,
                _override: 0,
                //0=neutral, 1=L, 2=R
                _isolate: 0
                //bool
              }];
              var stackTop = void 0;
              var overflowIsolateCount = 0;
              var overflowEmbeddingCount = 0;
              var validIsolateCount = 0;
              charTypeCounts.clear();
              for (var i$2 = paragraph.start; i$2 <= paragraph.end; i$2++) {
                var charType = charTypes[i$2];
                stackTop = statusStack[statusStack.length - 1];
                charTypeCounts.set(charType, (charTypeCounts.get(charType) || 0) + 1);
                if (charType & NEUTRAL_ISOLATE_TYPES) {
                  charTypeCounts.set(NEUTRAL_ISOLATE_TYPES, (charTypeCounts.get(NEUTRAL_ISOLATE_TYPES) || 0) + 1);
                }
                if (charType & FORMATTING_TYPES) {
                  if (charType & (TYPE_RLE | TYPE_LRE)) {
                    embedLevels[i$2] = stackTop._level;
                    var level = (charType === TYPE_RLE ? nextOdd : nextEven)(stackTop._level);
                    if (level <= MAX_DEPTH && !overflowIsolateCount && !overflowEmbeddingCount) {
                      statusStack.push({
                        _level: level,
                        _override: 0,
                        _isolate: 0
                      });
                    } else if (!overflowIsolateCount) {
                      overflowEmbeddingCount++;
                    }
                  } else if (charType & (TYPE_RLO | TYPE_LRO)) {
                    embedLevels[i$2] = stackTop._level;
                    var level$1 = (charType === TYPE_RLO ? nextOdd : nextEven)(stackTop._level);
                    if (level$1 <= MAX_DEPTH && !overflowIsolateCount && !overflowEmbeddingCount) {
                      statusStack.push({
                        _level: level$1,
                        _override: charType & TYPE_RLO ? TYPE_R : TYPE_L,
                        _isolate: 0
                      });
                    } else if (!overflowIsolateCount) {
                      overflowEmbeddingCount++;
                    }
                  } else if (charType & ISOLATE_INIT_TYPES) {
                    if (charType & TYPE_FSI) {
                      charType = determineAutoEmbedLevel(i$2 + 1, true) === 1 ? TYPE_RLI : TYPE_LRI;
                    }
                    embedLevels[i$2] = stackTop._level;
                    if (stackTop._override) {
                      changeCharType(i$2, stackTop._override);
                    }
                    var level$2 = (charType === TYPE_RLI ? nextOdd : nextEven)(stackTop._level);
                    if (level$2 <= MAX_DEPTH && overflowIsolateCount === 0 && overflowEmbeddingCount === 0) {
                      validIsolateCount++;
                      statusStack.push({
                        _level: level$2,
                        _override: 0,
                        _isolate: 1,
                        _isolInitIndex: i$2
                      });
                    } else {
                      overflowIsolateCount++;
                    }
                  } else if (charType & TYPE_PDI) {
                    if (overflowIsolateCount > 0) {
                      overflowIsolateCount--;
                    } else if (validIsolateCount > 0) {
                      overflowEmbeddingCount = 0;
                      while (!statusStack[statusStack.length - 1]._isolate) {
                        statusStack.pop();
                      }
                      var isolInitIndex = statusStack[statusStack.length - 1]._isolInitIndex;
                      if (isolInitIndex != null) {
                        isolationPairs.set(isolInitIndex, i$2);
                        isolationPairs.set(i$2, isolInitIndex);
                      }
                      statusStack.pop();
                      validIsolateCount--;
                    }
                    stackTop = statusStack[statusStack.length - 1];
                    embedLevels[i$2] = stackTop._level;
                    if (stackTop._override) {
                      changeCharType(i$2, stackTop._override);
                    }
                  } else if (charType & TYPE_PDF) {
                    if (overflowIsolateCount === 0) {
                      if (overflowEmbeddingCount > 0) {
                        overflowEmbeddingCount--;
                      } else if (!stackTop._isolate && statusStack.length > 1) {
                        statusStack.pop();
                        stackTop = statusStack[statusStack.length - 1];
                      }
                    }
                    embedLevels[i$2] = stackTop._level;
                  } else if (charType & TYPE_B) {
                    embedLevels[i$2] = paragraph.level;
                  }
                } else {
                  embedLevels[i$2] = stackTop._level;
                  if (stackTop._override && charType !== TYPE_BN) {
                    changeCharType(i$2, stackTop._override);
                  }
                }
              }
              var levelRuns = [];
              var currentRun = null;
              for (var i$3 = paragraph.start; i$3 <= paragraph.end; i$3++) {
                var charType$1 = charTypes[i$3];
                if (!(charType$1 & BN_LIKE_TYPES)) {
                  var lvl = embedLevels[i$3];
                  var isIsolInit = charType$1 & ISOLATE_INIT_TYPES;
                  var isPDI = charType$1 === TYPE_PDI;
                  if (currentRun && lvl === currentRun._level) {
                    currentRun._end = i$3;
                    currentRun._endsWithIsolInit = isIsolInit;
                  } else {
                    levelRuns.push(currentRun = {
                      _start: i$3,
                      _end: i$3,
                      _level: lvl,
                      _startsWithPDI: isPDI,
                      _endsWithIsolInit: isIsolInit
                    });
                  }
                }
              }
              var isolatingRunSeqs = [];
              for (var runIdx = 0; runIdx < levelRuns.length; runIdx++) {
                var run = levelRuns[runIdx];
                if (!run._startsWithPDI || run._startsWithPDI && !isolationPairs.has(run._start)) {
                  var seqRuns = [currentRun = run];
                  for (var pdiIndex = void 0; currentRun && currentRun._endsWithIsolInit && (pdiIndex = isolationPairs.get(currentRun._end)) != null; ) {
                    for (var i$4 = runIdx + 1; i$4 < levelRuns.length; i$4++) {
                      if (levelRuns[i$4]._start === pdiIndex) {
                        seqRuns.push(currentRun = levelRuns[i$4]);
                        break;
                      }
                    }
                  }
                  var seqIndices = [];
                  for (var i$5 = 0; i$5 < seqRuns.length; i$5++) {
                    var run$1 = seqRuns[i$5];
                    for (var j = run$1._start; j <= run$1._end; j++) {
                      seqIndices.push(j);
                    }
                  }
                  var firstLevel = embedLevels[seqIndices[0]];
                  var prevLevel = paragraph.level;
                  for (var i$6 = seqIndices[0] - 1; i$6 >= 0; i$6--) {
                    if (!(charTypes[i$6] & BN_LIKE_TYPES)) {
                      prevLevel = embedLevels[i$6];
                      break;
                    }
                  }
                  var lastIndex = seqIndices[seqIndices.length - 1];
                  var lastLevel = embedLevels[lastIndex];
                  var nextLevel = paragraph.level;
                  if (!(charTypes[lastIndex] & ISOLATE_INIT_TYPES)) {
                    for (var i$7 = lastIndex + 1; i$7 <= paragraph.end; i$7++) {
                      if (!(charTypes[i$7] & BN_LIKE_TYPES)) {
                        nextLevel = embedLevels[i$7];
                        break;
                      }
                    }
                  }
                  isolatingRunSeqs.push({
                    _seqIndices: seqIndices,
                    _sosType: Math.max(prevLevel, firstLevel) % 2 ? TYPE_R : TYPE_L,
                    _eosType: Math.max(nextLevel, lastLevel) % 2 ? TYPE_R : TYPE_L
                  });
                }
              }
              for (var seqIdx = 0; seqIdx < isolatingRunSeqs.length; seqIdx++) {
                var ref = isolatingRunSeqs[seqIdx];
                var seqIndices$1 = ref._seqIndices;
                var sosType = ref._sosType;
                var eosType = ref._eosType;
                var embedDirection = embedLevels[seqIndices$1[0]] & 1 ? TYPE_R : TYPE_L;
                if (charTypeCounts.get(TYPE_NSM)) {
                  for (var si = 0; si < seqIndices$1.length; si++) {
                    var i$8 = seqIndices$1[si];
                    if (charTypes[i$8] & TYPE_NSM) {
                      var prevType = sosType;
                      for (var sj = si - 1; sj >= 0; sj--) {
                        if (!(charTypes[seqIndices$1[sj]] & BN_LIKE_TYPES)) {
                          prevType = charTypes[seqIndices$1[sj]];
                          break;
                        }
                      }
                      changeCharType(i$8, prevType & (ISOLATE_INIT_TYPES | TYPE_PDI) ? TYPE_ON : prevType);
                    }
                  }
                }
                if (charTypeCounts.get(TYPE_EN)) {
                  for (var si$1 = 0; si$1 < seqIndices$1.length; si$1++) {
                    var i$9 = seqIndices$1[si$1];
                    if (charTypes[i$9] & TYPE_EN) {
                      for (var sj$1 = si$1 - 1; sj$1 >= -1; sj$1--) {
                        var prevCharType = sj$1 === -1 ? sosType : charTypes[seqIndices$1[sj$1]];
                        if (prevCharType & STRONG_TYPES) {
                          if (prevCharType === TYPE_AL) {
                            changeCharType(i$9, TYPE_AN);
                          }
                          break;
                        }
                      }
                    }
                  }
                }
                if (charTypeCounts.get(TYPE_AL)) {
                  for (var si$2 = 0; si$2 < seqIndices$1.length; si$2++) {
                    var i$10 = seqIndices$1[si$2];
                    if (charTypes[i$10] & TYPE_AL) {
                      changeCharType(i$10, TYPE_R);
                    }
                  }
                }
                if (charTypeCounts.get(TYPE_ES) || charTypeCounts.get(TYPE_CS)) {
                  for (var si$3 = 1; si$3 < seqIndices$1.length - 1; si$3++) {
                    var i$11 = seqIndices$1[si$3];
                    if (charTypes[i$11] & (TYPE_ES | TYPE_CS)) {
                      var prevType$1 = 0, nextType = 0;
                      for (var sj$2 = si$3 - 1; sj$2 >= 0; sj$2--) {
                        prevType$1 = charTypes[seqIndices$1[sj$2]];
                        if (!(prevType$1 & BN_LIKE_TYPES)) {
                          break;
                        }
                      }
                      for (var sj$3 = si$3 + 1; sj$3 < seqIndices$1.length; sj$3++) {
                        nextType = charTypes[seqIndices$1[sj$3]];
                        if (!(nextType & BN_LIKE_TYPES)) {
                          break;
                        }
                      }
                      if (prevType$1 === nextType && (charTypes[i$11] === TYPE_ES ? prevType$1 === TYPE_EN : prevType$1 & (TYPE_EN | TYPE_AN))) {
                        changeCharType(i$11, prevType$1);
                      }
                    }
                  }
                }
                if (charTypeCounts.get(TYPE_EN)) {
                  for (var si$4 = 0; si$4 < seqIndices$1.length; si$4++) {
                    var i$12 = seqIndices$1[si$4];
                    if (charTypes[i$12] & TYPE_EN) {
                      for (var sj$4 = si$4 - 1; sj$4 >= 0 && charTypes[seqIndices$1[sj$4]] & (TYPE_ET | BN_LIKE_TYPES); sj$4--) {
                        changeCharType(seqIndices$1[sj$4], TYPE_EN);
                      }
                      for (si$4++; si$4 < seqIndices$1.length && charTypes[seqIndices$1[si$4]] & (TYPE_ET | BN_LIKE_TYPES | TYPE_EN); si$4++) {
                        if (charTypes[seqIndices$1[si$4]] !== TYPE_EN) {
                          changeCharType(seqIndices$1[si$4], TYPE_EN);
                        }
                      }
                    }
                  }
                }
                if (charTypeCounts.get(TYPE_ET) || charTypeCounts.get(TYPE_ES) || charTypeCounts.get(TYPE_CS)) {
                  for (var si$5 = 0; si$5 < seqIndices$1.length; si$5++) {
                    var i$13 = seqIndices$1[si$5];
                    if (charTypes[i$13] & (TYPE_ET | TYPE_ES | TYPE_CS)) {
                      changeCharType(i$13, TYPE_ON);
                      for (var sj$5 = si$5 - 1; sj$5 >= 0 && charTypes[seqIndices$1[sj$5]] & BN_LIKE_TYPES; sj$5--) {
                        changeCharType(seqIndices$1[sj$5], TYPE_ON);
                      }
                      for (var sj$6 = si$5 + 1; sj$6 < seqIndices$1.length && charTypes[seqIndices$1[sj$6]] & BN_LIKE_TYPES; sj$6++) {
                        changeCharType(seqIndices$1[sj$6], TYPE_ON);
                      }
                    }
                  }
                }
                if (charTypeCounts.get(TYPE_EN)) {
                  for (var si$6 = 0, prevStrongType = sosType; si$6 < seqIndices$1.length; si$6++) {
                    var i$14 = seqIndices$1[si$6];
                    var type = charTypes[i$14];
                    if (type & TYPE_EN) {
                      if (prevStrongType === TYPE_L) {
                        changeCharType(i$14, TYPE_L);
                      }
                    } else if (type & STRONG_TYPES) {
                      prevStrongType = type;
                    }
                  }
                }
                if (charTypeCounts.get(NEUTRAL_ISOLATE_TYPES)) {
                  var R_TYPES_FOR_N_STEPS = TYPE_R | TYPE_EN | TYPE_AN;
                  var STRONG_TYPES_FOR_N_STEPS = R_TYPES_FOR_N_STEPS | TYPE_L;
                  var bracketPairs = [];
                  {
                    var openerStack = [];
                    for (var si$7 = 0; si$7 < seqIndices$1.length; si$7++) {
                      if (charTypes[seqIndices$1[si$7]] & NEUTRAL_ISOLATE_TYPES) {
                        var char = string[seqIndices$1[si$7]];
                        var oppositeBracket = void 0;
                        if (openingToClosingBracket(char) !== null) {
                          if (openerStack.length < 63) {
                            openerStack.push({ char, seqIndex: si$7 });
                          } else {
                            break;
                          }
                        } else if ((oppositeBracket = closingToOpeningBracket(char)) !== null) {
                          for (var stackIdx = openerStack.length - 1; stackIdx >= 0; stackIdx--) {
                            var stackChar = openerStack[stackIdx].char;
                            if (stackChar === oppositeBracket || stackChar === closingToOpeningBracket(getCanonicalBracket(char)) || openingToClosingBracket(getCanonicalBracket(stackChar)) === char) {
                              bracketPairs.push([openerStack[stackIdx].seqIndex, si$7]);
                              openerStack.length = stackIdx;
                              break;
                            }
                          }
                        }
                      }
                    }
                    bracketPairs.sort(function(a, b) {
                      return a[0] - b[0];
                    });
                  }
                  for (var pairIdx = 0; pairIdx < bracketPairs.length; pairIdx++) {
                    var ref$1 = bracketPairs[pairIdx];
                    var openSeqIdx = ref$1[0];
                    var closeSeqIdx = ref$1[1];
                    var foundStrongType = false;
                    var useStrongType = 0;
                    for (var si$8 = openSeqIdx + 1; si$8 < closeSeqIdx; si$8++) {
                      var i$15 = seqIndices$1[si$8];
                      if (charTypes[i$15] & STRONG_TYPES_FOR_N_STEPS) {
                        foundStrongType = true;
                        var lr = charTypes[i$15] & R_TYPES_FOR_N_STEPS ? TYPE_R : TYPE_L;
                        if (lr === embedDirection) {
                          useStrongType = lr;
                          break;
                        }
                      }
                    }
                    if (foundStrongType && !useStrongType) {
                      useStrongType = sosType;
                      for (var si$9 = openSeqIdx - 1; si$9 >= 0; si$9--) {
                        var i$16 = seqIndices$1[si$9];
                        if (charTypes[i$16] & STRONG_TYPES_FOR_N_STEPS) {
                          var lr$1 = charTypes[i$16] & R_TYPES_FOR_N_STEPS ? TYPE_R : TYPE_L;
                          if (lr$1 !== embedDirection) {
                            useStrongType = lr$1;
                          } else {
                            useStrongType = embedDirection;
                          }
                          break;
                        }
                      }
                    }
                    if (useStrongType) {
                      charTypes[seqIndices$1[openSeqIdx]] = charTypes[seqIndices$1[closeSeqIdx]] = useStrongType;
                      if (useStrongType !== embedDirection) {
                        for (var si$10 = openSeqIdx + 1; si$10 < seqIndices$1.length; si$10++) {
                          if (!(charTypes[seqIndices$1[si$10]] & BN_LIKE_TYPES)) {
                            if (getBidiCharType(string[seqIndices$1[si$10]]) & TYPE_NSM) {
                              charTypes[seqIndices$1[si$10]] = useStrongType;
                            }
                            break;
                          }
                        }
                      }
                      if (useStrongType !== embedDirection) {
                        for (var si$11 = closeSeqIdx + 1; si$11 < seqIndices$1.length; si$11++) {
                          if (!(charTypes[seqIndices$1[si$11]] & BN_LIKE_TYPES)) {
                            if (getBidiCharType(string[seqIndices$1[si$11]]) & TYPE_NSM) {
                              charTypes[seqIndices$1[si$11]] = useStrongType;
                            }
                            break;
                          }
                        }
                      }
                    }
                  }
                  for (var si$12 = 0; si$12 < seqIndices$1.length; si$12++) {
                    if (charTypes[seqIndices$1[si$12]] & NEUTRAL_ISOLATE_TYPES) {
                      var niRunStart = si$12, niRunEnd = si$12;
                      var prevType$2 = sosType;
                      for (var si2 = si$12 - 1; si2 >= 0; si2--) {
                        if (charTypes[seqIndices$1[si2]] & BN_LIKE_TYPES) {
                          niRunStart = si2;
                        } else {
                          prevType$2 = charTypes[seqIndices$1[si2]] & R_TYPES_FOR_N_STEPS ? TYPE_R : TYPE_L;
                          break;
                        }
                      }
                      var nextType$1 = eosType;
                      for (var si2$1 = si$12 + 1; si2$1 < seqIndices$1.length; si2$1++) {
                        if (charTypes[seqIndices$1[si2$1]] & (NEUTRAL_ISOLATE_TYPES | BN_LIKE_TYPES)) {
                          niRunEnd = si2$1;
                        } else {
                          nextType$1 = charTypes[seqIndices$1[si2$1]] & R_TYPES_FOR_N_STEPS ? TYPE_R : TYPE_L;
                          break;
                        }
                      }
                      for (var sj$7 = niRunStart; sj$7 <= niRunEnd; sj$7++) {
                        charTypes[seqIndices$1[sj$7]] = prevType$2 === nextType$1 ? prevType$2 : embedDirection;
                      }
                      si$12 = niRunEnd;
                    }
                  }
                }
              }
              for (var i$17 = paragraph.start; i$17 <= paragraph.end; i$17++) {
                var level$3 = embedLevels[i$17];
                var type$1 = charTypes[i$17];
                if (level$3 & 1) {
                  if (type$1 & (TYPE_L | TYPE_EN | TYPE_AN)) {
                    embedLevels[i$17]++;
                  }
                } else {
                  if (type$1 & TYPE_R) {
                    embedLevels[i$17]++;
                  } else if (type$1 & (TYPE_AN | TYPE_EN)) {
                    embedLevels[i$17] += 2;
                  }
                }
                if (type$1 & BN_LIKE_TYPES) {
                  embedLevels[i$17] = i$17 === 0 ? paragraph.level : embedLevels[i$17 - 1];
                }
                if (i$17 === paragraph.end || getBidiCharType(string[i$17]) & (TYPE_S | TYPE_B)) {
                  for (var j$1 = i$17; j$1 >= 0 && getBidiCharType(string[j$1]) & TRAILING_TYPES; j$1--) {
                    embedLevels[j$1] = paragraph.level;
                  }
                }
              }
            }
            return {
              levels: embedLevels,
              paragraphs
            };
            function determineAutoEmbedLevel(start, isFSI) {
              for (var i2 = start; i2 < string.length; i2++) {
                var charType2 = charTypes[i2];
                if (charType2 & (TYPE_R | TYPE_AL)) {
                  return 1;
                }
                if (charType2 & (TYPE_B | TYPE_L) || isFSI && charType2 === TYPE_PDI) {
                  return 0;
                }
                if (charType2 & ISOLATE_INIT_TYPES) {
                  var pdi = indexOfMatchingPDI(i2);
                  i2 = pdi === -1 ? string.length : pdi;
                }
              }
              return 0;
            }
            function indexOfMatchingPDI(isolateStart) {
              var isolationLevel = 1;
              for (var i2 = isolateStart + 1; i2 < string.length; i2++) {
                var charType2 = charTypes[i2];
                if (charType2 & TYPE_B) {
                  break;
                }
                if (charType2 & TYPE_PDI) {
                  if (--isolationLevel === 0) {
                    return i2;
                  }
                } else if (charType2 & ISOLATE_INIT_TYPES) {
                  isolationLevel++;
                }
              }
              return -1;
            }
          }
          var data = "14>1,j>2,t>2,u>2,1a>g,2v3>1,1>1,1ge>1,1wd>1,b>1,1j>1,f>1,ai>3,-2>3,+1,8>1k0,-1jq>1y7,-1y6>1hf,-1he>1h6,-1h5>1ha,-1h8>1qi,-1pu>1,6>3u,-3s>7,6>1,1>1,f>1,1>1,+2,3>1,1>1,+13,4>1,1>1,6>1eo,-1ee>1,3>1mg,-1me>1mk,-1mj>1mi,-1mg>1mi,-1md>1,1>1,+2,1>10k,-103>1,1>1,4>1,5>1,1>1,+10,3>1,1>8,-7>8,+1,-6>7,+1,a>1,1>1,u>1,u6>1,1>1,+5,26>1,1>1,2>1,2>2,8>1,7>1,4>1,1>1,+5,b8>1,1>1,+3,1>3,-2>1,2>1,1>1,+2,c>1,3>1,1>1,+2,h>1,3>1,a>1,1>1,2>1,3>1,1>1,d>1,f>1,3>1,1a>1,1>1,6>1,7>1,13>1,k>1,1>1,+19,4>1,1>1,+2,2>1,1>1,+18,m>1,a>1,1>1,lk>1,1>1,4>1,2>1,f>1,3>1,1>1,+3,db>1,1>1,+3,3>1,1>1,+2,14qm>1,1>1,+1,6>1,4j>1,j>2,t>2,u>2,2>1,+1";
          var mirrorMap;
          function parse() {
            if (!mirrorMap) {
              var ref = parseCharacterMap(data, true);
              var map2 = ref.map;
              var reverseMap = ref.reverseMap;
              reverseMap.forEach(function(value, key) {
                map2.set(key, value);
              });
              mirrorMap = map2;
            }
          }
          function getMirroredCharacter(char) {
            parse();
            return mirrorMap.get(char) || null;
          }
          function getMirroredCharactersMap(string, embeddingLevels, start, end) {
            var strLen = string.length;
            start = Math.max(0, start == null ? 0 : +start);
            end = Math.min(strLen - 1, end == null ? strLen - 1 : +end);
            var map2 = /* @__PURE__ */ new Map();
            for (var i = start; i <= end; i++) {
              if (embeddingLevels[i] & 1) {
                var mirror = getMirroredCharacter(string[i]);
                if (mirror !== null) {
                  map2.set(i, mirror);
                }
              }
            }
            return map2;
          }
          function getReorderSegments(string, embeddingLevelsResult, start, end) {
            var strLen = string.length;
            start = Math.max(0, start == null ? 0 : +start);
            end = Math.min(strLen - 1, end == null ? strLen - 1 : +end);
            var segments = [];
            embeddingLevelsResult.paragraphs.forEach(function(paragraph) {
              var lineStart = Math.max(start, paragraph.start);
              var lineEnd = Math.min(end, paragraph.end);
              if (lineStart < lineEnd) {
                var lineLevels = embeddingLevelsResult.levels.slice(lineStart, lineEnd + 1);
                for (var i = lineEnd; i >= lineStart && getBidiCharType(string[i]) & TRAILING_TYPES; i--) {
                  lineLevels[i] = paragraph.level;
                }
                var maxLevel = paragraph.level;
                var minOddLevel = Infinity;
                for (var i$1 = 0; i$1 < lineLevels.length; i$1++) {
                  var level = lineLevels[i$1];
                  if (level > maxLevel) {
                    maxLevel = level;
                  }
                  if (level < minOddLevel) {
                    minOddLevel = level | 1;
                  }
                }
                for (var lvl = maxLevel; lvl >= minOddLevel; lvl--) {
                  for (var i$2 = 0; i$2 < lineLevels.length; i$2++) {
                    if (lineLevels[i$2] >= lvl) {
                      var segStart = i$2;
                      while (i$2 + 1 < lineLevels.length && lineLevels[i$2 + 1] >= lvl) {
                        i$2++;
                      }
                      if (i$2 > segStart) {
                        segments.push([segStart + lineStart, i$2 + lineStart]);
                      }
                    }
                  }
                }
              }
            });
            return segments;
          }
          function getReorderedString(string, embedLevelsResult, start, end) {
            var indices = getReorderedIndices(string, embedLevelsResult, start, end);
            var chars = [].concat(string);
            indices.forEach(function(charIndex, i) {
              chars[i] = (embedLevelsResult.levels[charIndex] & 1 ? getMirroredCharacter(string[charIndex]) : null) || string[charIndex];
            });
            return chars.join("");
          }
          function getReorderedIndices(string, embedLevelsResult, start, end) {
            var segments = getReorderSegments(string, embedLevelsResult, start, end);
            var indices = [];
            for (var i = 0; i < string.length; i++) {
              indices[i] = i;
            }
            segments.forEach(function(ref) {
              var start2 = ref[0];
              var end2 = ref[1];
              var slice = indices.slice(start2, end2 + 1);
              for (var i2 = slice.length; i2--; ) {
                indices[end2 - i2] = slice[i2];
              }
            });
            return indices;
          }
          exports2.closingToOpeningBracket = closingToOpeningBracket;
          exports2.getBidiCharType = getBidiCharType;
          exports2.getBidiCharTypeName = getBidiCharTypeName;
          exports2.getCanonicalBracket = getCanonicalBracket;
          exports2.getEmbeddingLevels = getEmbeddingLevels;
          exports2.getMirroredCharacter = getMirroredCharacter;
          exports2.getMirroredCharactersMap = getMirroredCharactersMap;
          exports2.getReorderSegments = getReorderSegments;
          exports2.getReorderedIndices = getReorderedIndices;
          exports2.getReorderedString = getReorderedString;
          exports2.openingToClosingBracket = openingToClosingBracket;
          Object.defineProperty(exports2, "__esModule", { value: true });
          return exports2;
        })({});
        return bidi2;
      }
      return bidiFactory2;
    }));
  }
});

// ../inkpdf/node_modules/regenerator-runtime/runtime.js
var require_runtime = __commonJS({
  "../inkpdf/node_modules/regenerator-runtime/runtime.js"(exports, module) {
    var runtime = (function(exports2) {
      "use strict";
      var Op = Object.prototype;
      var hasOwn = Op.hasOwnProperty;
      var defineProperty = Object.defineProperty || function(obj, key, desc) {
        obj[key] = desc.value;
      };
      var undefined2;
      var $Symbol = typeof Symbol === "function" ? Symbol : {};
      var iteratorSymbol = $Symbol.iterator || "@@iterator";
      var asyncIteratorSymbol = $Symbol.asyncIterator || "@@asyncIterator";
      var toStringTagSymbol = $Symbol.toStringTag || "@@toStringTag";
      function define2(obj, key, value) {
        Object.defineProperty(obj, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true
        });
        return obj[key];
      }
      try {
        define2({}, "");
      } catch (err) {
        define2 = function(obj, key, value) {
          return obj[key] = value;
        };
      }
      function wrap(innerFn, outerFn, self2, tryLocsList) {
        var protoGenerator = outerFn && outerFn.prototype instanceof Generator ? outerFn : Generator;
        var generator = Object.create(protoGenerator.prototype);
        var context = new Context(tryLocsList || []);
        defineProperty(generator, "_invoke", { value: makeInvokeMethod(innerFn, self2, context) });
        return generator;
      }
      exports2.wrap = wrap;
      function tryCatch(fn, obj, arg) {
        try {
          return { type: "normal", arg: fn.call(obj, arg) };
        } catch (err) {
          return { type: "throw", arg: err };
        }
      }
      var GenStateSuspendedStart = "suspendedStart";
      var GenStateSuspendedYield = "suspendedYield";
      var GenStateExecuting = "executing";
      var GenStateCompleted = "completed";
      var ContinueSentinel = {};
      function Generator() {
      }
      function GeneratorFunction() {
      }
      function GeneratorFunctionPrototype() {
      }
      var IteratorPrototype = {};
      define2(IteratorPrototype, iteratorSymbol, function() {
        return this;
      });
      var getProto = Object.getPrototypeOf;
      var NativeIteratorPrototype = getProto && getProto(getProto(values([])));
      if (NativeIteratorPrototype && NativeIteratorPrototype !== Op && hasOwn.call(NativeIteratorPrototype, iteratorSymbol)) {
        IteratorPrototype = NativeIteratorPrototype;
      }
      var Gp = GeneratorFunctionPrototype.prototype = Generator.prototype = Object.create(IteratorPrototype);
      GeneratorFunction.prototype = GeneratorFunctionPrototype;
      defineProperty(Gp, "constructor", { value: GeneratorFunctionPrototype, configurable: true });
      defineProperty(
        GeneratorFunctionPrototype,
        "constructor",
        { value: GeneratorFunction, configurable: true }
      );
      GeneratorFunction.displayName = define2(
        GeneratorFunctionPrototype,
        toStringTagSymbol,
        "GeneratorFunction"
      );
      function defineIteratorMethods(prototype) {
        ["next", "throw", "return"].forEach(function(method) {
          define2(prototype, method, function(arg) {
            return this._invoke(method, arg);
          });
        });
      }
      exports2.isGeneratorFunction = function(genFun) {
        var ctor = typeof genFun === "function" && genFun.constructor;
        return ctor ? ctor === GeneratorFunction || // For the native GeneratorFunction constructor, the best we can
        // do is to check its .name property.
        (ctor.displayName || ctor.name) === "GeneratorFunction" : false;
      };
      exports2.mark = function(genFun) {
        if (Object.setPrototypeOf) {
          Object.setPrototypeOf(genFun, GeneratorFunctionPrototype);
        } else {
          genFun.__proto__ = GeneratorFunctionPrototype;
          define2(genFun, toStringTagSymbol, "GeneratorFunction");
        }
        genFun.prototype = Object.create(Gp);
        return genFun;
      };
      exports2.awrap = function(arg) {
        return { __await: arg };
      };
      function AsyncIterator(generator, PromiseImpl) {
        function invoke(method, arg, resolve, reject) {
          var record = tryCatch(generator[method], generator, arg);
          if (record.type === "throw") {
            reject(record.arg);
          } else {
            var result = record.arg;
            var value = result.value;
            if (value && typeof value === "object" && hasOwn.call(value, "__await")) {
              return PromiseImpl.resolve(value.__await).then(function(value2) {
                invoke("next", value2, resolve, reject);
              }, function(err) {
                invoke("throw", err, resolve, reject);
              });
            }
            return PromiseImpl.resolve(value).then(function(unwrapped) {
              result.value = unwrapped;
              resolve(result);
            }, function(error) {
              return invoke("throw", error, resolve, reject);
            });
          }
        }
        var previousPromise;
        function enqueue(method, arg) {
          function callInvokeWithMethodAndArg() {
            return new PromiseImpl(function(resolve, reject) {
              invoke(method, arg, resolve, reject);
            });
          }
          return previousPromise = // If enqueue has been called before, then we want to wait until
          // all previous Promises have been resolved before calling invoke,
          // so that results are always delivered in the correct order. If
          // enqueue has not been called before, then it is important to
          // call invoke immediately, without waiting on a callback to fire,
          // so that the async generator function has the opportunity to do
          // any necessary setup in a predictable way. This predictability
          // is why the Promise constructor synchronously invokes its
          // executor callback, and why async functions synchronously
          // execute code before the first await. Since we implement simple
          // async functions in terms of async generators, it is especially
          // important to get this right, even though it requires care.
          previousPromise ? previousPromise.then(
            callInvokeWithMethodAndArg,
            // Avoid propagating failures to Promises returned by later
            // invocations of the iterator.
            callInvokeWithMethodAndArg
          ) : callInvokeWithMethodAndArg();
        }
        defineProperty(this, "_invoke", { value: enqueue });
      }
      defineIteratorMethods(AsyncIterator.prototype);
      define2(AsyncIterator.prototype, asyncIteratorSymbol, function() {
        return this;
      });
      exports2.AsyncIterator = AsyncIterator;
      exports2.async = function(innerFn, outerFn, self2, tryLocsList, PromiseImpl) {
        if (PromiseImpl === void 0) PromiseImpl = Promise;
        var iter = new AsyncIterator(
          wrap(innerFn, outerFn, self2, tryLocsList),
          PromiseImpl
        );
        return exports2.isGeneratorFunction(outerFn) ? iter : iter.next().then(function(result) {
          return result.done ? result.value : iter.next();
        });
      };
      function makeInvokeMethod(innerFn, self2, context) {
        var state = GenStateSuspendedStart;
        return function invoke(method, arg) {
          if (state === GenStateExecuting) {
            throw new Error("Generator is already running");
          }
          if (state === GenStateCompleted) {
            if (method === "throw") {
              throw arg;
            }
            return doneResult();
          }
          context.method = method;
          context.arg = arg;
          while (true) {
            var delegate = context.delegate;
            if (delegate) {
              var delegateResult = maybeInvokeDelegate(delegate, context);
              if (delegateResult) {
                if (delegateResult === ContinueSentinel) continue;
                return delegateResult;
              }
            }
            if (context.method === "next") {
              context.sent = context._sent = context.arg;
            } else if (context.method === "throw") {
              if (state === GenStateSuspendedStart) {
                state = GenStateCompleted;
                throw context.arg;
              }
              context.dispatchException(context.arg);
            } else if (context.method === "return") {
              context.abrupt("return", context.arg);
            }
            state = GenStateExecuting;
            var record = tryCatch(innerFn, self2, context);
            if (record.type === "normal") {
              state = context.done ? GenStateCompleted : GenStateSuspendedYield;
              if (record.arg === ContinueSentinel) {
                continue;
              }
              return {
                value: record.arg,
                done: context.done
              };
            } else if (record.type === "throw") {
              state = GenStateCompleted;
              context.method = "throw";
              context.arg = record.arg;
            }
          }
        };
      }
      function maybeInvokeDelegate(delegate, context) {
        var methodName = context.method;
        var method = delegate.iterator[methodName];
        if (method === undefined2) {
          context.delegate = null;
          if (methodName === "throw" && delegate.iterator["return"]) {
            context.method = "return";
            context.arg = undefined2;
            maybeInvokeDelegate(delegate, context);
            if (context.method === "throw") {
              return ContinueSentinel;
            }
          }
          if (methodName !== "return") {
            context.method = "throw";
            context.arg = new TypeError(
              "The iterator does not provide a '" + methodName + "' method"
            );
          }
          return ContinueSentinel;
        }
        var record = tryCatch(method, delegate.iterator, context.arg);
        if (record.type === "throw") {
          context.method = "throw";
          context.arg = record.arg;
          context.delegate = null;
          return ContinueSentinel;
        }
        var info = record.arg;
        if (!info) {
          context.method = "throw";
          context.arg = new TypeError("iterator result is not an object");
          context.delegate = null;
          return ContinueSentinel;
        }
        if (info.done) {
          context[delegate.resultName] = info.value;
          context.next = delegate.nextLoc;
          if (context.method !== "return") {
            context.method = "next";
            context.arg = undefined2;
          }
        } else {
          return info;
        }
        context.delegate = null;
        return ContinueSentinel;
      }
      defineIteratorMethods(Gp);
      define2(Gp, toStringTagSymbol, "Generator");
      define2(Gp, iteratorSymbol, function() {
        return this;
      });
      define2(Gp, "toString", function() {
        return "[object Generator]";
      });
      function pushTryEntry(locs) {
        var entry = { tryLoc: locs[0] };
        if (1 in locs) {
          entry.catchLoc = locs[1];
        }
        if (2 in locs) {
          entry.finallyLoc = locs[2];
          entry.afterLoc = locs[3];
        }
        this.tryEntries.push(entry);
      }
      function resetTryEntry(entry) {
        var record = entry.completion || {};
        record.type = "normal";
        delete record.arg;
        entry.completion = record;
      }
      function Context(tryLocsList) {
        this.tryEntries = [{ tryLoc: "root" }];
        tryLocsList.forEach(pushTryEntry, this);
        this.reset(true);
      }
      exports2.keys = function(val) {
        var object = Object(val);
        var keys = [];
        for (var key in object) {
          keys.push(key);
        }
        keys.reverse();
        return function next() {
          while (keys.length) {
            var key2 = keys.pop();
            if (key2 in object) {
              next.value = key2;
              next.done = false;
              return next;
            }
          }
          next.done = true;
          return next;
        };
      };
      function values(iterable) {
        if (iterable != null) {
          var iteratorMethod = iterable[iteratorSymbol];
          if (iteratorMethod) {
            return iteratorMethod.call(iterable);
          }
          if (typeof iterable.next === "function") {
            return iterable;
          }
          if (!isNaN(iterable.length)) {
            var i = -1, next = function next2() {
              while (++i < iterable.length) {
                if (hasOwn.call(iterable, i)) {
                  next2.value = iterable[i];
                  next2.done = false;
                  return next2;
                }
              }
              next2.value = undefined2;
              next2.done = true;
              return next2;
            };
            return next.next = next;
          }
        }
        throw new TypeError(typeof iterable + " is not iterable");
      }
      exports2.values = values;
      function doneResult() {
        return { value: undefined2, done: true };
      }
      Context.prototype = {
        constructor: Context,
        reset: function(skipTempReset) {
          this.prev = 0;
          this.next = 0;
          this.sent = this._sent = undefined2;
          this.done = false;
          this.delegate = null;
          this.method = "next";
          this.arg = undefined2;
          this.tryEntries.forEach(resetTryEntry);
          if (!skipTempReset) {
            for (var name in this) {
              if (name.charAt(0) === "t" && hasOwn.call(this, name) && !isNaN(+name.slice(1))) {
                this[name] = undefined2;
              }
            }
          }
        },
        stop: function() {
          this.done = true;
          var rootEntry = this.tryEntries[0];
          var rootRecord = rootEntry.completion;
          if (rootRecord.type === "throw") {
            throw rootRecord.arg;
          }
          return this.rval;
        },
        dispatchException: function(exception) {
          if (this.done) {
            throw exception;
          }
          var context = this;
          function handle(loc, caught) {
            record.type = "throw";
            record.arg = exception;
            context.next = loc;
            if (caught) {
              context.method = "next";
              context.arg = undefined2;
            }
            return !!caught;
          }
          for (var i = this.tryEntries.length - 1; i >= 0; --i) {
            var entry = this.tryEntries[i];
            var record = entry.completion;
            if (entry.tryLoc === "root") {
              return handle("end");
            }
            if (entry.tryLoc <= this.prev) {
              var hasCatch = hasOwn.call(entry, "catchLoc");
              var hasFinally = hasOwn.call(entry, "finallyLoc");
              if (hasCatch && hasFinally) {
                if (this.prev < entry.catchLoc) {
                  return handle(entry.catchLoc, true);
                } else if (this.prev < entry.finallyLoc) {
                  return handle(entry.finallyLoc);
                }
              } else if (hasCatch) {
                if (this.prev < entry.catchLoc) {
                  return handle(entry.catchLoc, true);
                }
              } else if (hasFinally) {
                if (this.prev < entry.finallyLoc) {
                  return handle(entry.finallyLoc);
                }
              } else {
                throw new Error("try statement without catch or finally");
              }
            }
          }
        },
        abrupt: function(type, arg) {
          for (var i = this.tryEntries.length - 1; i >= 0; --i) {
            var entry = this.tryEntries[i];
            if (entry.tryLoc <= this.prev && hasOwn.call(entry, "finallyLoc") && this.prev < entry.finallyLoc) {
              var finallyEntry = entry;
              break;
            }
          }
          if (finallyEntry && (type === "break" || type === "continue") && finallyEntry.tryLoc <= arg && arg <= finallyEntry.finallyLoc) {
            finallyEntry = null;
          }
          var record = finallyEntry ? finallyEntry.completion : {};
          record.type = type;
          record.arg = arg;
          if (finallyEntry) {
            this.method = "next";
            this.next = finallyEntry.finallyLoc;
            return ContinueSentinel;
          }
          return this.complete(record);
        },
        complete: function(record, afterLoc) {
          if (record.type === "throw") {
            throw record.arg;
          }
          if (record.type === "break" || record.type === "continue") {
            this.next = record.arg;
          } else if (record.type === "return") {
            this.rval = this.arg = record.arg;
            this.method = "return";
            this.next = "end";
          } else if (record.type === "normal" && afterLoc) {
            this.next = afterLoc;
          }
          return ContinueSentinel;
        },
        finish: function(finallyLoc) {
          for (var i = this.tryEntries.length - 1; i >= 0; --i) {
            var entry = this.tryEntries[i];
            if (entry.finallyLoc === finallyLoc) {
              this.complete(entry.completion, entry.afterLoc);
              resetTryEntry(entry);
              return ContinueSentinel;
            }
          }
        },
        "catch": function(tryLoc) {
          for (var i = this.tryEntries.length - 1; i >= 0; --i) {
            var entry = this.tryEntries[i];
            if (entry.tryLoc === tryLoc) {
              var record = entry.completion;
              if (record.type === "throw") {
                var thrown = record.arg;
                resetTryEntry(entry);
              }
              return thrown;
            }
          }
          throw new Error("illegal catch attempt");
        },
        delegateYield: function(iterable, resultName, nextLoc) {
          this.delegate = {
            iterator: values(iterable),
            resultName,
            nextLoc
          };
          if (this.method === "next") {
            this.arg = undefined2;
          }
          return ContinueSentinel;
        }
      };
      return exports2;
    })(
      // If this script is executing as a CommonJS module, use module.exports
      // as the regeneratorRuntime namespace. Otherwise create a new empty
      // object. Either way, the resulting object will be used to initialize
      // the regeneratorRuntime variable at the top of this file.
      typeof module === "object" ? module.exports : {}
    );
    try {
      regeneratorRuntime = runtime;
    } catch (accidentalStrictMode) {
      if (typeof globalThis === "object") {
        globalThis.regeneratorRuntime = runtime;
      } else {
        Function("r", "regeneratorRuntime = r")(runtime);
      }
    }
  }
});

// src/shared/i18n.ts
var strings = {};
var locale = "en";
var plurals = new Intl.PluralRules("en");
var numbers = new Intl.NumberFormat("en");
var bare = new Intl.NumberFormat("en", { useGrouping: false });
function setLocale(code, catalog) {
  locale = code;
  strings = catalog;
  try {
    plurals = new Intl.PluralRules(code);
    numbers = new Intl.NumberFormat(code);
    bare = new Intl.NumberFormat(code, { useGrouping: false });
  } catch {
    plurals = new Intl.PluralRules("en");
    numbers = new Intl.NumberFormat("en");
    bare = new Intl.NumberFormat("en", { useGrouping: false });
  }
}
{
  const preset = globalThis.inkleaf?.i18n;
  if (preset && preset.locale !== "en") setLocale(preset.locale, preset.strings);
}

// src/renderer/fonts.ts
var import_bidi_js = __toESM(require_bidi());

// src/renderer/script-fonts.ts
var import_runtime = __toESM(require_runtime());

// src/renderer/fonts.ts
var measureCanvas = document.createElement("canvas").getContext("2d");
var bidi = (0, import_bidi_js.default)();

// src/renderer/geometry.ts
var RAD = Math.PI / 180;

// src/renderer/text-editor.ts
var RTL_TEXT = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
function editorAlign(annot) {
  if (annot.align) return annot.align;
  return RTL_TEXT.test(annot.text) ? "right" : "left";
}

// tests/text-align-rule.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
console.log("where a paragraph sits in the editor");
check("a right-aligned paragraph keeps the right", editorAlign({ text: "\u0639\u0642\u062F \u0625\u064A\u062C\u0627\u0631", align: "right" }) === "right");
check("a centred paragraph stays centred", editorAlign({ text: "\u0639\u0642\u062F \u0625\u064A\u062C\u0627\u0631", align: "center" }) === "center");
check("a left-aligned paragraph keeps the left", editorAlign({ text: "A paragraph", align: "left" }) === "left");
check("justified stays justified", editorAlign({ text: "\u0646\u0635", align: "justify" }) === "justify");
check("an Arabic paragraph with no alignment sits at the right", editorAlign({ text: "\u0639\u0642\u062F \u0625\u064A\u062C\u0627\u0631 \u0634\u0642\u0629 \u0633\u0643\u0646\u064A\u0629 \u0662\u0660\u0662\u0666" }) === "right");
check("an English paragraph with no alignment sits at the left", editorAlign({ text: "A paragraph in English" }) === "left");
check(
  "mixed text starts on the edge of its first letter",
  editorAlign({ text: "\u0639\u0642\u062F \u0625\u064A\u062C\u0627\u0631 \u2014 Invoice 2026" }) === "right" && editorAlign({ text: "Invoice \u2014 \u0639\u0642\u062F \u0625\u064A\u062C\u0627\u0631" }) === "left"
);
if (failures) {
  console.log(`
${failures} failed`);
  process.exit(1);
}
console.log("\nAll alignment-rule checks passed.");
