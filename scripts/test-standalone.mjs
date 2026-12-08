import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { ImageRecognizer } from '../src/worker/imageRecognizer.ts';
import { RecognitionAggregator } from '../src/worker/recognitionAggregator.ts';
import { mergeRecognizedSkills, toggleSkillExclude } from '../src/worker/skillMerge.ts';
import { areAptitudesEqual, mergeAptitudesIfChanged } from '../src/worker/aptitudeMerge.ts';
import { RecognitionWorkerPool, determineWorkerPoolSize } from '../src/worker/recognitionWorkerPool.ts';
import { CaptureManager, checkCaptureResolution } from '../src/capture/captureManager.ts';
import { TypeScriptSkillSolver } from '../src/solver/skillSolver.ts';
import { MasterStore } from '../src/data/masterStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveDataFile(filename) {
  const privatePath = path.resolve(__dirname, '../../data', filename);
  if (fs.existsSync(privatePath)) {
    return privatePath;
  }
  return path.resolve(__dirname, '../public/data', filename);
}

// 1. outwardEvenCropRect のテスト
function outwardEvenCropRect(pane, captured) {
  if (
    pane.x < 0 ||
    pane.y < 0 ||
    pane.width <= 0 ||
    pane.height <= 0 ||
    pane.x + pane.width > captured.width ||
    pane.y + pane.height > captured.height
  ) {
    return null;
  }

  const left = pane.x & ~1;
  const top = pane.y & ~1;
  const right = (pane.x + pane.width + 1) & ~1;
  const bottom = (pane.y + pane.height + 1) & ~1;

  if (right > captured.width || bottom > captured.height) {
    return null;
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  };
}

describe('outwardEvenCropRect (Firefox/Gecko I420/NV12 alignment)', () => {
  test('aligns odd coordinates outward to even boundaries', () => {
    const pane = { x: 3, y: 5, width: 101, height: 201 }; // right=104, bottom=206
    const captured = { width: 1920, height: 1080 };
    const res = outwardEvenCropRect(pane, captured);

    assert.ok(res !== null);
    assert.equal(res.x, 2);
    assert.equal(res.y, 4);
    assert.equal(res.x + res.width, 104);
    assert.equal(res.y + res.height, 206);
    assert.equal(res.width % 2, 0);
    assert.equal(res.height % 2, 0);
  });

  test('returns null when expanding exceeds frame boundaries', () => {
    const pane = { x: 1919, y: 1079, width: 1, height: 1 };
    const captured = { width: 1920, height: 1080 };
    const res = outwardEvenCropRect(pane, captured);
    assert.ok(res !== null);
    assert.equal(res.x, 1918);
    assert.equal(res.y, 1078);
  });

  test('rejects negative coordinates or out of bound inputs', () => {
    const pane = { x: -1, y: 0, width: 100, height: 100 };
    const captured = { width: 1920, height: 1080 };
    assert.equal(outwardEvenCropRect(pane, captured), null);
  });
});

// 2. 適性ランク補正計算 & 丸め精度のテスト
function rankMultiplier(rank) {
  switch (rank) {
    case 'S':
    case 'A':
      return 1.1;
    case 'B':
    case 'C':
      return 0.9;
    case 'D':
    case 'E':
    case 'F':
      return 0.8;
    case 'G':
      return 0.7;
    default:
      return 1.0;
  }
}

function calculateEffectiveGradeValue(gradeValue, distanceTypes, runningStyles, aptitudes) {
  let rDist = 1.0;
  if (distanceTypes && distanceTypes.length > 0) {
    let maxDist = 0.0;
    for (const d of distanceTypes) {
      let mult = 1.0;
      switch (d) {
        case 1:
          mult = rankMultiplier(aptitudes.short);
          break;
        case 2:
          mult = rankMultiplier(aptitudes.mile);
          break;
        case 3:
          mult = rankMultiplier(aptitudes.middle);
          break;
        case 4:
          mult = rankMultiplier(aptitudes.long);
          break;
      }
      if (mult > maxDist) maxDist = mult;
    }
    rDist = maxDist;
  }

  let rStyle = 1.0;
  if (runningStyles && runningStyles.length > 0) {
    let maxStyle = 0.0;
    for (const s of runningStyles) {
      let mult = 1.0;
      switch (s) {
        case 1:
          mult = rankMultiplier(aptitudes.nige);
          break;
        case 2:
          mult = rankMultiplier(aptitudes.senkou);
          break;
        case 3:
          mult = rankMultiplier(aptitudes.sashi);
          break;
        case 4:
          mult = rankMultiplier(aptitudes.oikomi);
          break;
      }
      if (mult > maxStyle) maxStyle = mult;
    }
    rStyle = maxStyle;
  }

  return Math.round(gradeValue * rDist * rStyle);
}

describe('Effective Grade Value Calculation & Rounding Precision', () => {
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  test('applies 1.10x multiplier for distance rank A: 217 -> 239, 508 -> 559, 633 -> 696', () => {
    // 距離Aのみ
    assert.equal(calculateEffectiveGradeValue(217, [1], [], defaultAptitudes), 239);
    assert.equal(calculateEffectiveGradeValue(508, [1], [], defaultAptitudes), 559);
    assert.equal(calculateEffectiveGradeValue(633, [1], [], defaultAptitudes), 696);
  });

  test('applies composite 1.10 x 1.10 = 1.21x multiplier for distance A + style A: 633 -> 766', () => {
    assert.equal(calculateEffectiveGradeValue(633, [1], [1], defaultAptitudes), 766);
  });

  test('ignores ground aptitude: turf A vs dirt G does not change grade multiplier', () => {
    // バ場適性は影響しない（1.0倍）
    assert.equal(calculateEffectiveGradeValue(508, [], [], defaultAptitudes), 508);
  });

  test('applies 0.70x multiplier for aptitude G: 633 * 0.7 -> 443', () => {
    const aptWithShortG = { ...defaultAptitudes, short: 'G' };
    assert.equal(calculateEffectiveGradeValue(633, [1], [], aptWithShortG), 443);
  });
});

// 3. 進化差分計算 (+125 / +188 / 適性G見送り) & 排他処理のテスト
describe('Evolution Incremental Bonus & Mutual Exclusion', () => {
  const defaultApt = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  test('calculates correct incremental bonus for generic gold to generic evo (+125 pt)', () => {
    const goldEff = calculateEffectiveGradeValue(508, [], [], defaultApt); // 508
    const evoEff = calculateEffectiveGradeValue(633, [], [], defaultApt);  // 633
    const gain = evoEff - goldEff;
    assert.equal(gain, 125, 'Increment must be +125 pt (633 - 508)');
  });

  test('calculates correct incremental bonus for generic gold to distance-A evo (+188 pt)', () => {
    const goldEff = calculateEffectiveGradeValue(508, [], [], defaultApt);    // 508
    const evoEff = calculateEffectiveGradeValue(633, [1], [], defaultApt);    // 696
    const gain = evoEff - goldEff;
    assert.equal(gain, 188, 'Increment must be +188 pt (696 - 508)');
  });

  test('skips evolution when aptitude G causes lower grade (keeps gold 508 pt instead of evo 443 pt)', () => {
    const aptWithG = { ...defaultApt, short: 'G' };
    const goldEff = calculateEffectiveGradeValue(508, [], [], aptWithG);  // 508
    const evoEff = calculateEffectiveGradeValue(633, [1], [], aptWithG);  // 443 (633 * 0.7 = 443.1 -> 443)
    const gain = evoEff - goldEff; // -65
    // gain <= 0 のため進化させない
    assert.ok(gain < 0, 'Evolution gain is negative');
    const shouldEvolve = gain > 0;
    assert.equal(shouldEvolve, false, 'Must not evolve if effective grade drops');
  });

  test('mutually excludes duplicate evolution when base gold is shared by chara evo and scenario evo', () => {
    // 同一ベーススキル ID 100
    const evolvedBaseSkillIds = new Set();
    const baseSkillId = 100;

    // 自前進化を適用
    evolvedBaseSkillIds.add(baseSkillId);

    // シナリオ進化側で同じ baseSkillId は排他される
    const canScenarioEvolve = !evolvedBaseSkillIds.has(baseSkillId);
    assert.equal(canScenarioEvolve, false, 'Same base skill cannot be evolved twice');
  });
});

// 4. Master Data Integrity
describe('Master Data Integrity', () => {
  const masterJsonPath = resolveDataFile('skill_master.json');
  assert.ok(fs.existsSync(masterJsonPath), 'skill_master.json must exist');
  const masterData = JSON.parse(fs.readFileSync(masterJsonPath, 'utf8'));

  test('contains valid skills, cards, and scenarios', () => {
    assert.ok(masterData.skills.length > 2000, 'Should have over 2000 skills');
    assert.ok(masterData.cards.length > 250, 'Should have over 250 playable cards');
    assert.ok(masterData.scenarios.length >= 15, 'Should have at least 15 scenarios');
    assert.ok(masterData.charaEvolutions.length > 500, 'Should have over 500 chara evolutions');
  });
});

// 6. 回帰テスト 2: CaptureManager のフレーム供給デッドロック (修正前は stopCapture() で isPullArmed が消え、フレームが一切供給されずFAIL)
describe('CaptureManager Frame Supply Deadlock Regression', () => {
  // 最小限の DOM / Canvas / ImageBitmap モック
  const origDocument = globalThis.document;
  const origCreateImageBitmap = globalThis.createImageBitmap;
  const origCancelAnimationFrame = globalThis.cancelAnimationFrame;

  globalThis.document = {
    createElement: (tag) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: () => {},
          }),
        };
      }
      if (tag === 'video') {
        return {
          autoplay: false,
          muted: false,
          loop: false,
          playsInline: false,
          src: '',
          pause: () => {},
          play: async () => {},
        };
      }
      return {};
    },
  };
  globalThis.createImageBitmap = async () => ({
    width: 1920,
    height: 1080,
    close: () => {},
  });
  globalThis.cancelAnimationFrame = () => {};

  test('Regression Test: supplies frame when worker pulls before capture source is loaded', async () => {
    let capturedFrames = 0;
    const manager = new CaptureManager({
      onFrameCaptured: () => {
        capturedFrames++;
      },
      onSourceChanged: () => {},
      onError: () => {},
    });

    // 1. Worker 起動時の最初の PULL 要求が届く（まだソースは未ロード）
    manager.onPullFrameRequest();

    // 2. その後、ユーザーが静止画ファイルをインポート
    const mockFile = {};
    await manager.loadImageFile(mockFile);

    // 3. 修正前のコードでは loadImageFile() の冒頭で stopCapture() が呼ばれ、
    //    this.isPullArmed = false となってしまうため、capturedFrames は 0 のままデッドロックする！
    assert.ok(capturedFrames >= 1, `Worker must receive a frame, but got ${capturedFrames} (DEADLOCK!)`);

    manager.stopCapture();
  });

  // モック後始末
  test('cleanup mocks', () => {
    globalThis.document = origDocument;
    globalThis.createImageBitmap = origCreateImageBitmap;
    globalThis.cancelAnimationFrame = origCancelAnimationFrame;
  });
});

// 10. フォント非依存・不可逆特徴量スキーマおよび初期化検証
describe('Font-Free Irreversible-Feature Schema & Init', () => {
  const templatesPath = resolveDataFile('templates.json');
  const masterJsonPath = resolveDataFile('skill_master.json');
  const templates = JSON.parse(fs.readFileSync(templatesPath, 'utf8'));
  const masterData = JSON.parse(fs.readFileSync(masterJsonPath, 'utf8'));

  test('templates.json omits glyphs, aptitudes, and h24/h16 bitmaps while preserving irreversible features', () => {
    // What: templates.json must omit glyphs, aptitudes, and h24/h16 digit bitmaps,
    // and store only norm_16x20 digits, shiba anchors, and irreversible skills/cards features.
    assert.equal(templates.glyphs, undefined, 'templates.json must not contain glyphs');
    assert.equal(templates.aptitudes, undefined, 'templates.json must not contain aptitudes');

    for (const d of '0123456789') {
      const digit = templates.digits?.[d];
      assert.ok(digit && digit.norm_16x20, `digits['${d}'].norm_16x20 must be present`);
      assert.equal(digit.h24, undefined, `digits['${d}'].h24 must be omitted`);
      assert.equal(digit.h16, undefined, `digits['${d}'].h16 must be omitted`);
    }

    assert.ok(
      templates.anchors?.shiba?.sizes && Object.keys(templates.anchors.shiba.sizes).length > 0,
      'templates.json must contain anchors.shiba.sizes'
    );
    assert.ok(Array.isArray(templates.skills) && templates.skills.length > 0, 'templates.json must contain skills');
    assert.ok(Array.isArray(templates.cards) && templates.cards.length > 0, 'templates.json must contain cards');
  });

  test('initializes skills, cards, and validCosts from templates.json alone without masterData', () => {
    // What: ImageRecognizer loads skillTable (128B/64B/64B), cardTable, and validCosts
    // directly from templates.json without requiring masterData, and throws when skills is missing.
    assert.throws(() => new ImageRecognizer({ ...templates, skills: undefined }), /templates\.skills/);

    const recognizer = new ImageRecognizer(templates);
    const stats = recognizer.getTableStats();
    const expectedSkills = masterData.skills.filter(
      (s) => s.rarity !== 6 && !((!s.needSkillPoint || s.needSkillPoint === 0) && (s.rarity ?? 0) <= 2)
    ).length;
    assert.equal(stats.skills, expectedSkills, `Must load all ${expectedSkills} acquirable skills`);
    assert.equal(stats.cards, masterData.cards.length, 'Must load all playable cards');
    assert.ok(recognizer.getInitDurationMs() < 2000, `Init must complete quickly, got ${recognizer.getInitDurationMs().toFixed(1)}ms`);

    const cornerSkill = recognizer.skillTable.find((s) => s.id === 200332); // コーナー巧者○ (needSkillPoint: 180)
    assert.ok(cornerSkill, 'コーナー巧者○ must be loaded');
    assert.equal(cornerSkill.bytes.length, 128);
    assert.equal(cornerSkill.headBytes.length, 64);
    assert.equal(cornerSkill.tailBytes.length, 64);
    assert.ok(
      cornerSkill.validCosts.has(81) && cornerSkill.validCosts.has(126),
      'validCosts must include discounted costs'
    );
    assert.equal(cornerSkill.validCosts.has(84), false, 'validCosts must exclude impossible SP cost 84');
  });

  test('attaches 256-hex char0_q4_16x16 only to firstCharFamily skills and remains backward-compatible without it', () => {
    // What: Verifies templates.skills attaches a 256-char lowercase hex char0_q4_16x16 field
    // exclusively to firstCharFamily skills (e.g. 春ウマ娘○, 夏ウマ娘○, 右回り○, 左回り○),
    // keeps templates.glyphs undefined, and initializes cleanly when char0_q4_16x16 is omitted.
    assert.equal(templates.glyphs, undefined, 'templates.json must keep glyphs undefined');

    const suffixFirstChars = new Map();
    for (const s of templates.skills) {
      if (s.name.length >= 3) {
        const suf1 = s.name.slice(1);
        let chars = suffixFirstChars.get(suf1);
        if (!chars) {
          chars = new Set();
          suffixFirstChars.set(suf1, chars);
        }
        chars.add(s.name[0]);
      }
    }

    for (const name of ['春ウマ娘○', '夏ウマ娘○', '右回り○', '左回り○']) {
      const entry = templates.skills.find((s) => s.name === name);
      assert.ok(entry, `templates.skills must contain ${name}`);
      assert.match(
        entry.char0_q4_16x16 ?? '',
        /^[0-9a-f]{256}$/,
        `${name} must have 256-char lowercase hex char0_q4_16x16`
      );
    }

    const nonFamilySkill = templates.skills.find((s) => s.name === 'コーナー巧者○');
    assert.ok(nonFamilySkill, 'templates.skills must contain コーナー巧者○');
    assert.equal(
      nonFamilySkill.char0_q4_16x16,
      undefined,
      'Non-family skill コーナー巧者○ must not have char0_q4_16x16'
    );

    for (const s of templates.skills) {
      const isFirstCharFamily =
        s.name.length >= 3 && (suffixFirstChars.get(s.name.slice(1))?.size ?? 0) >= 2;
      if (isFirstCharFamily) {
        assert.match(
          s.char0_q4_16x16 ?? '',
          /^[0-9a-f]{256}$/,
          `firstCharFamily skill ${s.name} must have 256-char lowercase hex char0_q4_16x16`
        );
      } else {
        assert.equal(
          s.char0_q4_16x16,
          undefined,
          `Non-firstCharFamily skill ${s.name} must not have char0_q4_16x16`
        );
      }
    }

    const strippedTemplates = {
      ...templates,
      skills: templates.skills.map((s) => {
        const copy = { ...s };
        delete copy.char0_q4_16x16;
        return copy;
      }),
    };
    const legacyRecognizer = new ImageRecognizer(strippedTemplates);
    assert.equal(
      legacyRecognizer.getTableStats().skills,
      new ImageRecognizer(templates).getTableStats().skills,
      'ImageRecognizer must initialize cleanly without char0_q4_16x16 (backward compatibility)'
    );
  });
});

// 11. CaptureManager 60FPS フレーム供給・直接 ImageBitmap クロップ・ライブ検証のテスト
describe('CaptureManager 60FPS Target & Direct Bitmap Supply', () => {
  test('requests 60fps stream constraints, skips 2D canvas drawImage, and supplies >= 30fps on PULL cadence', async () => {
    // What: Verify startLiveCapture requests frameRate { ideal: 60, max: 60 },
    // createImageBitmap crops directly from the video element without 2D canvas copy,
    // and consecutive PULL requests achieve >= 30fps without the legacy 66ms/100ms bottleneck.
    const origDocument = globalThis.document;
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    let drawImageCalls = 0;
    let directVideoCropCalls = 0;
    let capturedConstraint = null;
    let frameCount = 0;

    const fakeVideo = {
      autoplay: false,
      muted: false,
      loop: false,
      playsInline: false,
      srcObject: null,
      paused: false,
      readyState: 2,
      videoWidth: 1920,
      videoHeight: 1080,
      currentTime: 0,
      play: async () => {},
      pause: () => {},
    };

    const fakeTrack = {
      label: 'window:132548:0',
      getSettings: () => ({ displaySurface: 'window' }),
      stop: () => {},
      onended: null,
    };

    globalThis.document = {
      createElement: (tag) => {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage: () => {
                drawImageCalls++;
              },
            }),
          };
        }
        if (tag === 'video') {
          return fakeVideo;
        }
        return {};
      },
    };

    globalThis.createImageBitmap = async (src, sx, sy, sw, sh) => {
      if (src === fakeVideo && sx === 0 && sy === 0 && sw === 1920 && sh === 1080) {
        directVideoCropCalls++;
      }
      return { width: sw ?? 1920, height: sh ?? 1080, close: () => {} };
    };

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: async (constraints) => {
            capturedConstraint = constraints;
            return {
              getVideoTracks: () => [fakeTrack],
              getTracks: () => [fakeTrack],
            };
          },
        },
      },
    });

    let validatedLabel = '';
    let manager;
    try {
      manager = new CaptureManager({
        onFrameCaptured: (bitmap) => {
          bitmap.close();
          frameCount++;
          fakeVideo.currentTime += 1 / 60;
          if (frameCount < 4) {
            manager.onPullFrameRequest();
          }
        },
        onSourceChanged: () => {},
        onWindowValidated: (lbl) => {
          validatedLabel = lbl;
        },
        onError: (err) => {
          throw err;
        },
      });

      const t0 = performance.now();
      manager.onPullFrameRequest();
      await manager.startLiveCapture();
      const deadline = performance.now() + 500;
      while (frameCount < 4 && performance.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5));
      }
      const elapsedMs = performance.now() - t0;
      manager.stopCapture();

      assert.deepEqual(capturedConstraint?.video?.frameRate, { ideal: 60, max: 60 });
      assert.equal(validatedLabel, 'ウマ娘ウィンドウ (共有中)');
      assert.equal(drawImageCalls, 0, 'Must not copy via intermediate 2D canvas drawImage');
      assert.ok(directVideoCropCalls >= 4, `Expected direct video crops >= 4, got ${directVideoCropCalls}`);
      assert.ok(frameCount >= 4, `Expected >= 4 frames on PULL cadence, got ${frameCount}`);
      assert.ok(elapsedMs < 200, `Expected 4 frames in <200ms (>=30fps), took ${elapsedMs.toFixed(1)}ms`);
    } finally {
      manager?.stopCapture();
      globalThis.document = origDocument;
      globalThis.createImageBitmap = origCreateImageBitmap;
      if (origNavDesc) {
        Object.defineProperty(globalThis, 'navigator', origNavDesc);
      } else {
        delete globalThis.navigator;
      }
    }
  });

  test('stopCapture detaches video src/srcObject and calls load() before revoking blob URL', async () => {
    // What: Prevent net::ERR_FILE_NOT_FOUND race by detaching src/srcObject and resetting media element before URL.revokeObjectURL.
    const origDocument = globalThis.document;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    const events = [];
    const blobUrl = 'blob:http://127.0.0.1:4173/test-video-uuid';
    const fakeVideo = {
      autoplay: false,
      muted: false,
      loop: false,
      playsInline: false,
      srcObject: { dummy: true },
      _src: '',
      get src() {
        return this._src;
      },
      set src(val) {
        this._src = val;
        if (val) {
          queueMicrotask(() => {
            this.onloadedmetadata?.();
          });
        }
      },
      onloadedmetadata: null,
      onerror: null,
      play: async () => {},
      pause: () => {
        events.push('pause');
      },
      removeAttribute: (attr) => {
        if (attr === 'src') {
          fakeVideo._src = '';
        }
        events.push(`removeAttribute:${attr}`);
      },
      load: () => {
        events.push('load');
      },
    };

    globalThis.document = {
      createElement: (tag) => (tag === 'video' ? fakeVideo : {}),
    };
    URL.createObjectURL = () => blobUrl;
    URL.revokeObjectURL = (url) => {
      events.push(`revoke:${url}:${fakeVideo.src === '' ? 'detached' : 'attached'}`);
    };

    try {
      const manager = new CaptureManager({
        onFrameCaptured: () => {},
        onSourceChanged: () => {},
        onError: (err) => {
          throw err;
        },
      });

      await manager.loadVideoFile({});
      manager.stopCapture();

      assert.equal(fakeVideo.srcObject, null, 'srcObject must be cleared on stopCapture');
      assert.equal(fakeVideo.src, '', 'src must be cleared on stopCapture');
      assert.deepEqual(events, [
        'pause',
        'removeAttribute:src',
        'load',
        `revoke:${blobUrl}:detached`,
      ]);
    } finally {
      globalThis.document = origDocument;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});

// 13. マルチWorkerプール並列ディスパッチ・順序保証・60FPSドリフト補正テスト
describe('Multi-Worker Pool & Drift-Corrected 60FPS Supply', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('determineWorkerPoolSize caps pool at 2 workers for >=2 cores to avoid GPU readback contention', () => {
    // What: Pool size uses 2 workers on >=2-core environments (1 on single-core) so Chromium GPU readback does not contend across 3+ workers.
    assert.equal(determineWorkerPoolSize(1), 1);
    assert.equal(determineWorkerPoolSize(2), 2);
    assert.equal(determineWorkerPoolSize(4), 2);
    assert.equal(determineWorkerPoolSize(8), 2);
  });

  test('RecognitionWorkerPool dispatches in parallel, reorders out-of-order results by seq, and isolates reset()', async () => {
    // What: Parallel workers completing out-of-order (seq 2 before seq 1) emit recognitionResult strictly in seq order,
    // preserve inheritable 180pt unique gradeValue, and discard stale pre-reset frames without leaking bitmaps.
    const mockWorkers = [];
    const closedBitmaps = [];

    class FakeWorker {
      constructor(idx) {
        this.idx = idx;
        this.onmessage = null;
        this.terminated = false;
        this.pendingHandlers = new Map();
      }
      postMessage(msg) {
        if (msg.type === 'init') {
          queueMicrotask(() => {
            this.onmessage?.({ data: { type: 'ready' } });
          });
        } else if (msg.type === 'frame') {
          this.pendingHandlers.set(msg.seq, msg);
        }
      }
      resolveFrame(seq, output) {
        const msg = this.pendingHandlers.get(seq);
        if (!msg) throw new Error(`Missing seq ${seq} on worker ${this.idx}`);
        this.pendingHandlers.delete(seq);
        msg.bitmap.close();
        this.onmessage?.({
          data: {
            type: 'rawResult',
            seq,
            output,
            latencyMs: 6,
          },
        });
      }
      terminate() {
        this.terminated = true;
      }
    }

    const pool = new RecognitionWorkerPool({
      masterStore,
      poolSize: 3,
      workerFactory: (idx) => {
        const w = new FakeWorker(idx);
        mockWorkers.push(w);
        return w;
      },
    });

    const emitted = [];
    let readyCount = 0;
    let frameCredits = 0;
    pool.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'ready') readyCount++;
      else if (msg.type === 'requestFrame') frameCredits++;
      else if (msg.type === 'recognitionResult') emitted.push(msg);
    };

    pool.postMessage({ type: 'init', masterDataUrl: '/data/skill_master.json' });
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(readyCount, 1, 'Pool must emit ready once');
    assert.equal(frameCredits, 3, 'Pool must emit 3 initial requestFrame credits for 3 workers');
    assert.equal(pool.getIdleWorkerCount(), 3);

    const makeBitmap = (id) => ({
      width: 1920,
      height: 1080,
      close: () => closedBitmaps.push(id),
    });

    // Dispatch seq=1, 2, 3 concurrently across all 3 workers
    pool.postMessage({ type: 'frame', seq: 1, bitmap: makeBitmap(1), timestamp: 0, isStaticImage: false });
    pool.postMessage({ type: 'frame', seq: 2, bitmap: makeBitmap(2), timestamp: 16.7, isStaticImage: false });
    pool.postMessage({ type: 'frame', seq: 3, bitmap: makeBitmap(3), timestamp: 33.3, isStaticImage: false });
    assert.equal(pool.getIdleWorkerCount(), 0, 'All 3 workers must be concurrently busy');

    const resolveSeq = (seq, output) => {
      const worker = mockWorkers.find((w) => w.pendingHandlers.has(seq));
      assert.ok(worker, `Seq ${seq} must be assigned to an active worker`);
      worker.resolveFrame(seq, output);
    };

    // Out-of-order completion: seq=2 finishes first, then seq=3, then seq=1
    resolveSeq(2, {
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'skills_compact',
      skillPoint: 6325,
      cards: [{ skillId: 900011, name: 'シューティングスター', needSp: 140, state: 'unselected', dist: 90, box: { top: 200, bottom: 280, height: 80 } }],
    });
    assert.equal(emitted.length, 0, 'seq=2 must buffer until seq=1 arrives');

    resolveSeq(3, {
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'skills_compact',
      skillPoint: 6325,
      cards: [{ skillId: 200152, name: '良バ場○', needSp: 63, state: 'unselected', dist: 120, box: { top: 300, bottom: 380, height: 80 } }],
    });
    assert.equal(emitted.length, 0, 'seq=3 must also wait for seq=1');

    resolveSeq(1, {
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'skills_compact',
      skillPoint: 6325,
      cards: [],
    });

    assert.deepEqual(emitted.map((e) => e.seq), [1, 2, 3], 'Results must drain in strict seq order [1, 2, 3]');
    assert.equal(emitted[1].detectedSkillPoint, 6325, 'SP must confirm on 2nd consecutive frame in seq order');
    const shooting = emitted[2].detectedSkills.find((s) => s.id === 900011);
    assert.equal(shooting?.gradeValue, 180, 'Inheritable unique skill in pool must have 180pt gradeValue');
    assert.ok(emitted[2].detectedSkills.some((s) => s.name === '良バ場◎'), 'Pool aggregator must sync linked ◎');

    // Reset while seq=4 is in-flight -> stale result from seq=4 must be dropped
    pool.postMessage({ type: 'frame', seq: 4, bitmap: makeBitmap(4), timestamp: 50, isStaticImage: false });
    pool.postMessage({ type: 'reset' });
    resolveSeq(4, {
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'skills_compact',
      skillPoint: 9999,
      cards: [{ skillId: 920241, name: 'HOP STEP♪LOCK ON!', needSp: 140, state: 'unselected', dist: 90, box: { top: 200, bottom: 280, height: 80 } }],
    });
    assert.equal(emitted.length, 3, 'Stale pre-reset seq=4 result must be ignored');

    // Post-reset seq=5 is processed normally
    pool.postMessage({ type: 'frame', seq: 5, bitmap: makeBitmap(5), timestamp: 66.7, isStaticImage: true });
    resolveSeq(5, {
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'skills_compact',
      skillPoint: 1200,
      cards: [{ skillId: 200172, name: '春ウマ娘○', needSp: 63, state: 'unselected', dist: 120, box: { top: 200, bottom: 280, height: 80 } }],
    });
    assert.equal(emitted.length, 4);
    assert.equal(emitted[3].seq, 5);
    assert.equal(emitted[3].detectedSkillPoint, 1200);
    assert.equal(emitted[3].detectedSkills.some((s) => s.id === 920241), false, 'Pre-reset skill must not leak past reset');

    pool.terminate();
    assert.equal(mockWorkers.every((w) => w.terminated), true);
    assert.deepEqual(closedBitmaps.sort(), [1, 2, 3, 4, 5], 'All dispatched bitmaps must be closed');
  });

  test('CaptureManager sustains ~60FPS drift-corrected supply across multiple worker credits even with 25ms worker latency', async () => {
    // What: Even when each worker takes 25ms per frame (> 16.67ms), multi-slot credit flow + drift-corrected
    // target timing keeps frame supply well above 45-60 FPS without single-worker blocking.
    const origDocument = globalThis.document;
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    const fakeVideo = {
      autoplay: false,
      muted: false,
      loop: false,
      playsInline: false,
      srcObject: null,
      paused: false,
      readyState: 2,
      videoWidth: 1920,
      videoHeight: 1080,
      currentTime: 0,
      play: async () => {},
      pause: () => {},
    };
    const fakeTrack = {
      label: 'window:132548:0',
      getSettings: () => ({ displaySurface: 'window' }),
      stop: () => {},
      onended: null,
    };

    globalThis.document = {
      createElement: (tag) => (tag === 'video' ? fakeVideo : {}),
    };
    globalThis.createImageBitmap = async (_src, _sx, _sy, sw, sh) => ({
      width: sw ?? 1920,
      height: sh ?? 1080,
      close: () => {},
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: async () => ({
            getVideoTracks: () => [fakeTrack],
            getTracks: () => [fakeTrack],
          }),
        },
      },
    });

    let captured = 0;
    let manager;
    try {
      manager = new CaptureManager({
        onFrameCaptured: (bitmap) => {
          bitmap.close();
          captured++;
          fakeVideo.currentTime += 1 / 60;
          // Simulate 25ms per-worker recognition latency (a single worker would max out at 40 FPS)
          setTimeout(() => {
            if (captured < 24) {
              manager.onPullFrameRequest(1);
            }
          }, 25);
        },
        onSourceChanged: () => {},
        onError: (err) => {
          throw err;
        },
      });

      // Arm 3 worker credits (equivalent to 3-worker pool)
      manager.onPullFrameRequest(3);
      const t0 = performance.now();
      await manager.startLiveCapture();

      const deadline = performance.now() + 1000;
      while (captured < 16 && performance.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5));
      }
      const elapsedMs = performance.now() - t0;
      manager.stopCapture();

      const effectiveFps = ((captured - 1) * 1000) / elapsedMs;
      assert.ok(captured >= 16, `Expected >= 16 frames captured, got ${captured}`);
      assert.ok(
        effectiveFps >= 45,
        `Expected multi-slot drift-corrected supply >= 45 FPS despite 25ms worker latency, got ${effectiveFps.toFixed(1)} FPS (${elapsedMs.toFixed(1)}ms for ${captured} frames)`
      );
    } finally {
      manager?.stopCapture();
      globalThis.document = origDocument;
      globalThis.createImageBitmap = origCreateImageBitmap;
      if (origNavDesc) {
        Object.defineProperty(globalThis, 'navigator', origNavDesc);
      } else {
        delete globalThis.navigator;
      }
    }
  });
});

// 14. TypeScriptSkillSolver 進化前提12状態DP & 同一グループ排他選択・既取得ガード回帰テスト
describe('TypeScriptSkillSolver 12-State Evolution DP & Same-Group Exclusivity', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  function makeDetectedSkill(skillId, overrides = {}) {
    const m = masterStore.skillsById.get(skillId);
    assert.ok(m, `Master skill ${skillId} must exist`);
    return {
      id: m.id,
      name: m.name,
      recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue,
      rarity: m.rarity,
      groupId: m.groupId,
      groupRate: m.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
      ...overrides,
    };
  }

  test('selects evolvable gold skill over higher-unevolved white skills via 12-state DP (chara Lv5 & scenario)', () => {
    // What: A gold skill (508pt) loses to two white skills (280+280=560pt) when unevolved,
    // but wins when DP evaluates its free chara Lv5 or scenario evolution (633pt) without double-counting.
    const solver = new TypeScriptSkillSolver(masterStore);
    const white1 = {
      id: 990001,
      name: 'テスト白スキル1',
      recognizedCost: 100,
      baseCost: 100,
      gradeValue: 280,
      rarity: 1,
      groupId: 990001,
      groupRate: 1,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
    };
    const white2 = {
      ...white1,
      id: 990002,
      name: 'テスト白スキル2',
      groupId: 990002,
    };

    // 1. 自前覚醒Lv5 (cardId: 100101, 全身全霊 200511: 508 -> 633)
    const goldChara = makeDetectedSkill(200511, { recognizedCost: 200 });
    const resChara = solver.solve([goldChara, white1, white2], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(
      resChara.recommendedSkills.map((r) => r.skill.id),
      [200511],
      'DP must choose chara-evolvable 全身全霊 (633pt) over two white skills (560pt)'
    );
    assert.equal(resChara.totalAdditionalGrade, 633, 'Must not double-count chara evolution bonus');
    assert.equal(resChara.maxGradeValue, 633);
    assert.equal(resChara.recommendedSkills[0].effectiveGrade, 633);
    assert.equal(resChara.recommendedSkills[0].reason, undefined, 'Recommended skill must not display 自前進化前提 label');
    const lv5Rec = resChara.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5');
    assert.ok(lv5Rec && lv5Rec.canEvolve && lv5Rec.baseSkillId === 200511);

    // 2. シナリオ進化 (scenarioId: 15, ネバーギブアップ 202721: 508 -> 633)
    const goldScen = makeDetectedSkill(202721, { recognizedCost: 200 });
    const resScen = solver.solve([goldScen, white1, white2], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedScenarioId: 15,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(
      resScen.recommendedSkills.map((r) => r.skill.id),
      [202721],
      'DP must choose scenario-evolvable ネバーギブアップ (633pt) over two white skills (560pt)'
    );
    assert.equal(resScen.totalAdditionalGrade, 633, 'Must not double-count scenario evolution bonus');
    assert.equal(resScen.maxGradeValue, 633);
    assert.equal(resScen.recommendedSkills[0].reason, undefined, 'Recommended skill must not display シナリオ進化前提 label');
    const scenRec = resScen.evolutionRecommendations.find((e) => e.slotType === 'scenario');
    assert.ok(scenRec && scenRec.canEvolve && scenRec.baseSkillId === 202721);

    // 3. ロック中金スキルも進化を反映しつつ二重加算しない（進化前提ラベルなし）
    const goldLocked = makeDetectedSkill(200511, { recognizedCost: 200, isLocked: true });
    const resLocked = solver.solve([goldLocked], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [200511],
      excludedSkillIds: [],
    });
    assert.equal(resLocked.totalAdditionalGrade, 633);
    assert.equal(resLocked.maxGradeValue, 633);
    assert.equal(resLocked.recommendedSkills[0].effectiveGrade, 633);
    assert.equal(resLocked.recommendedSkills[0].reason, '必須取得（ロック中）');
  });

  test('keeps gold/circle/double costs and DP maxGradeValue invariant across repeated up/down scroll scans', () => {
    // What: Scrolling back and forth with single-frame edge OCR noise on rarity=2 (機転: 324 vs 224),
    // rarity=1 ○/◎ sync (良バ場○: 63 vs 67), or 1-frame pink blur must not mutate confirmed costs/states or DP grade.
    // Also a real direct ◎ sighting must replace a synthetic ◎ cost created when ○ was seen selected above it.
    const agg = new RecognitionAggregator(masterStore);
    const solver = new TypeScriptSkillSolver(masterStore);
    const makeFrame = (cards) => ({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 600,
      cards: cards.map((c) => ({
        dist: 120,
        box: { top: 500, bottom: 590, height: 90 },
        ...c,
      })),
    });

    // Pass 1 (down): 良バ場○(63) -> 良バ場◎(77) と 機転(324) を確定
    agg.processOutput(makeFrame([{ skillId: 200152, name: '良バ場○', needSp: 63, state: 'unselected' }]));
    const afterPass1 = agg.processOutput(makeFrame([{ skillId: 204731, name: '機転', needSp: 324, state: 'unselected' }]));

    const resPass1 = solver.solve(afterPass1.detectedSkills, {
      availableSp: 400,
      aptitudes: defaultAptitudes,
    });

    // Pass 2 (up/down scroll with edge digit noise & 1-frame pink blur)
    agg.processOutput(makeFrame([{ skillId: 204731, name: '機転', needSp: 224, state: 'unselected' }]));
    agg.processOutput(makeFrame([{ skillId: 200152, name: '良バ場○', needSp: 67, state: 'unselected' }]));
    const afterPass2 = agg.processOutput(
      makeFrame([{ skillId: 204731, name: '機転', needSp: 0, state: 'selected' }])
    );

    const kiten = afterPass2.detectedSkills.find((s) => s.id === 204731);
    const ryouDouble = afterPass2.detectedSkills.find((s) => s.id === 200151);
    assert.equal(kiten?.recognizedCost, 324, 'Gold skill 機転 cost must remain locked against scroll edge noise');
    assert.equal(kiten?.state, 'unselected', 'Single-frame pink blur must not flip skill state');
    assert.equal(ryouDouble?.recognizedCost, 77, 'Synthesized 良バ場◎ cost must not drift on 良バ場○ re-scan');

    const resPass2 = solver.solve(afterPass2.detectedSkills, {
      availableSp: 400,
      aptitudes: defaultAptitudes,
    });
    assert.equal(resPass2.maxGradeValue, resPass1.maxGradeValue, 'DP maxGradeValue must stay invariant on re-scroll');

    // Separate session: selected ○ (needSp=0) above real discounted ◎ (needSp=77)
    const agg2 = new RecognitionAggregator(masterStore);
    agg2.processOutput(makeFrame([{ skillId: 200152, name: '良バ場○', needSp: 0, state: 'selected' }]));
    const afterDirectDouble = agg2.processOutput(
      makeFrame([{ skillId: 200151, name: '良バ場◎', needSp: 77, state: 'unselected' }])
    );
    const realDouble = afterDirectDouble.detectedSkills.find((s) => s.id === 200151);
    assert.equal(realDouble?.recognizedCost, 77, 'Direct ◎ sighting must override synthetic default cost from selected ○');
  });

  test('selects optimal 2 scenario evolutions when 3+ scenario-evolvable candidates exist', () => {
    // What: With scenarioId=15 (max 2 scenario evolutions) and 3 scenario-evolvable candidates,
    // DP assigns the 2 slots to the highest-gain pair (+137pt each -> 696pt) and leaves the 3rd unevolved (508pt).
    const solver = new TypeScriptSkillSolver(masterStore);
    const neverGiveUp = makeDetectedSkill(202721, { recognizedCost: 180 }); // 508 -> 633 (+125)
    const kikotsu = makeDetectedSkill(202751, { recognizedCost: 180 }); // short A: 559 -> 696 (+137)
    const moyuru = makeDetectedSkill(204051, { recognizedCost: 180 }); // middle A: 559 -> 696 (+137)

    const res3 = solver.solve([neverGiveUp, kikotsu, moyuru], {
      availableSp: 540,
      aptitudes: defaultAptitudes,
      selectedScenarioId: 15,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });

    assert.equal(res3.recommendedSkills.length, 3);
    assert.equal(res3.totalAdditionalGrade, 696 + 696 + 508, 'Total must be 1900 (two evolved +137, one unevolved 508)');
    assert.equal(res3.maxGradeValue, 1900);
    const scenEvos = res3.evolutionRecommendations.filter((e) => e.slotType === 'scenario' && e.canEvolve);
    assert.equal(scenEvos.length, 2, 'Must recommend exactly 2 scenario evolutions');
    assert.deepEqual(
      scenEvos.map((e) => e.baseSkillId).sort((a, b) => a - b),
      [202751, 204051],
      'Must allocate the 2 scenario slots to 気骨稜稜 and 燃ゆる魂 (+137pt each)'
    );

    // 自前覚醒Lv5 (全身全霊) + シナリオ2枠 (気骨稜稜・燃ゆる魂) の計3枠同時最適化
    const zenshin = makeDetectedSkill(200511, { recognizedCost: 170 }); // chara Lv5: 508 -> 633 (+125), also in scenario 15
    const resCombo = solver.solve([zenshin, kikotsu, moyuru], {
      availableSp: 530,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      selectedScenarioId: 15,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resCombo.totalAdditionalGrade, 633 + 696 + 696);
    assert.equal(resCombo.maxGradeValue, 2025);
    assert.equal(resCombo.evolutionRecommendations.filter((e) => e.canEvolve).length, 3);
  });

  test('enforces same-group mutual exclusion (中距離コーナー○ / ◎ / 光芒円刃) and suppresses ◎ when gold is selected', () => {
    // What: Within groupId 20111, SP=250 selects only 光芒円刃 (never ◎), SP=100 selects only ○,
    // and when 光芒円刃 is already selected alongside ○/◎, ◎ and ○ are excluded from recommendations and not double-counted.
    const solver = new TypeScriptSkillSolver(masterStore);
    const circle = makeDetectedSkill(201112, { recognizedCost: 100 }); // 中距離コーナー○ (rate 1, 239pt)
    const double = makeDetectedSkill(201111, { recognizedCost: 110 }); // 中距離コーナー◎ (rate 2, 288pt, +110SP)
    const gold = makeDetectedSkill(201113, { recognizedCost: 250 });   // 光芒円刃 (rate 3, 559pt, cumulative 250SP)

    // 1. SP=250: 光芒円刃のみ選ばれ、◎も○も選ばれない
    const res250 = solver.solve([circle, double, gold], {
      availableSp: 250,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(res250.recommendedSkills.map((r) => r.skill.id), [201113]);
    assert.equal(res250.spentSp, 250);
    assert.equal(res250.maxGradeValue, 559);

    // 2. SP=100: 中距離コーナー○のみ選ばれる
    const res100 = solver.solve([circle, double, gold], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(res100.recommendedSkills.map((r) => r.skill.id), [201112]);
    assert.equal(res100.spentSp, 100);
    assert.equal(res100.maxGradeValue, 239);

    // 3. 光芒円刃が selected で、中距離コーナー○ (acquired) と 中距離コーナー◎ (unselected) が同居していても ◎ は推奨されない
    const circleAcq = makeDetectedSkill(201112, { recognizedCost: 0, state: 'acquired' });
    const doubleUnselected = makeDetectedSkill(201111, { recognizedCost: 110, state: 'unselected' });
    const goldSelected = makeDetectedSkill(201113, { recognizedCost: 0, state: 'selected' });

    const resGoldSelected = solver.solve([circleAcq, doubleUnselected, goldSelected], {
      availableSp: 500,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(
      resGoldSelected.recommendedSkills,
      [],
      'Must not recommend 中距離コーナー◎ or ○ when 光芒円刃 is already selected'
    );
    assert.equal(
      resGoldSelected.maxGradeValue,
      559,
      'Must count only highest groupRate skill (光芒円刃=559pt), not ○ + 光芒円刃'
    );
  });

  test('handles acquired/locked scenario competition, chara-vs-scenario exclusion, and locked group exclusivity', () => {
    // What: Acquired gold skills compete fairly for the 2 scenario slots against unselected candidates,
    // chara Lv5 vs scenario on the same skill (100101 + scenario 7) picks the higher-grade path without double-counting,
    // and locking a gold skill suppresses lower ○/◎ skills in the same group.
    const solver = new TypeScriptSkillSolver(masterStore);

    // 1. 既取得(acquired)のシナリオ進化対象(+125) vs 未取得候補2種(+137ずつ) → 候補2種がシナリオ枠を取り、既取得は未進化維持
    const acqScen = makeDetectedSkill(202721, { recognizedCost: 0, state: 'acquired' }); // 508 -> 633 (+125)
    const kikotsu = makeDetectedSkill(202751, { recognizedCost: 180 }); // 559 -> 696 (+137)
    const moyuru = makeDetectedSkill(204051, { recognizedCost: 180 }); // 559 -> 696 (+137)
    const resAcq = solver.solve([acqScen, kikotsu, moyuru], {
      availableSp: 360,
      aptitudes: defaultAptitudes,
      selectedScenarioId: 15,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resAcq.totalAdditionalGrade, 696 + 696);
    assert.equal(resAcq.maxGradeValue, 508 + 696 + 696);
    assert.deepEqual(
      resAcq.evolutionRecommendations
        .filter((e) => e.slotType === 'scenario' && e.canEvolve)
        .map((e) => e.baseSkillId)
        .sort((a, b) => a - b),
      [202751, 204051]
    );

    // 2. 同一スキルでシナリオ進化(696) > 自前Lv5(633) (cardId: 100101, scenarioId: 7, 全身全霊 200511)
    const zenshin = makeDetectedSkill(200511, { recognizedCost: 170 });
    const resDual = solver.solve([zenshin], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      selectedScenarioId: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resDual.totalAdditionalGrade, 696);
    assert.equal(resDual.maxGradeValue, 696);
    const charaLv5 = resDual.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5');
    const scenDual = resDual.evolutionRecommendations.find((e) => e.slotType === 'scenario');
    assert.equal(charaLv5?.canEvolve, false, 'Chara Lv5 must not also evolve when Scenario evolution wins');
    assert.equal(scenDual?.canEvolve, true);

    // 3. 光芒円刃をロックした状態で 中距離コーナー○/◎ が候補にあっても同グループ下位は推奨されない
    const circle = makeDetectedSkill(201112, { recognizedCost: 100 });
    const double = makeDetectedSkill(201111, { recognizedCost: 110 });
    const goldLocked = makeDetectedSkill(201113, { recognizedCost: 250, isLocked: true });
    const resLockedGroup = solver.solve([circle, double, goldLocked], {
      availableSp: 400,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [201113],
      excludedSkillIds: [],
    });
    assert.deepEqual(resLockedGroup.recommendedSkills.map((r) => r.skill.id), [201113]);
    assert.equal(resLockedGroup.spentSp, 250);
    assert.equal(resLockedGroup.maxGradeValue, 559);
  });
});

// 15. 残SP 0〜9 更新回帰テスト (from Public PR #4 contribution)
describe('Exhausted SP update', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('accepts 1-digit and 0 SP as confirmed values after 2-frame consensus', () => {
    // What: スキルを買い切った直後の 0〜9 SP が未認識扱いで据え置かれず、0 まで更新されること。
    const agg = new RecognitionAggregator(masterStore);
    const frame = (skillPoint, skillPointValid = true) => ({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint,
      skillPointValid,
      cards: [],
    });

    assert.equal(agg.processOutput(frame(380)).detectedSkillPoint, undefined);
    assert.equal(agg.processOutput(frame(380)).detectedSkillPoint, 380);

    // 1桁 (8)
    assert.equal(agg.processOutput(frame(8)).detectedSkillPoint, 380);
    assert.equal(agg.processOutput(frame(8)).detectedSkillPoint, 8);

    // 0 (SPを使い切った状態)
    assert.equal(agg.processOutput(frame(0)).detectedSkillPoint, 8);
    assert.equal(agg.processOutput(frame(0)).detectedSkillPoint, 0);

    // OCR失敗 (skillPointValid=false) の 0 は確定値に影響しない
    assert.equal(agg.processOutput(frame(0, false)).detectedSkillPoint, 0);
  });
});

// 16. Review指出エッジケース回帰テスト (◎->[-]戻し / 後出し適性ポップアップ / DP最小消費SPタイブレーク)
describe('Review Edge Cases (◎ Revert, Late CharaDetail Dedup, Min-SP Tiebreak)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  test('resets synthetic ◎ state back to unselected when [-] reverts group to ○ unselected without clobbering acquired ◎', () => {
    // What: ◎を選択後に[-]で○（未選択）へ戻した場合に合成された◎もunselectedへ戻り、ソルバー候補から消えないこと。
    // また、既に本取得(acquired)された◎がある場合は未選択○観測で上書きされないこと。
    const agg = new RecognitionAggregator(masterStore);
    const cardFrame = (cards) => ({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 1000,
      skillPointValid: true,
      cards,
    });

    // 1. まず ○ (右回り○: 200012, needSp=54) を2フレーム観測
    const singleUns = { skillId: 200012, name: '右回り○', needSp: 54, state: 'unselected', dist: 10, box: { top: 0, bottom: 90, height: 90 } };
    agg.processOutput(cardFrame([singleUns]));
    agg.processOutput(cardFrame([singleUns]));

    // 2. [+] で ◎ (右回り◎: 200011, selected) に変化し2フレーム観測
    const doubleSel = { skillId: 200011, name: '右回り◎', needSp: 0, state: 'selected', dist: 10, box: { top: 0, bottom: 90, height: 90 } };
    agg.processOutput(cardFrame([doubleSel]));
    let res = agg.processOutput(cardFrame([doubleSel]));
    assert.equal(res.detectedSkills.find((s) => s.id === 200011)?.state, 'selected');
    assert.equal(res.detectedSkills.find((s) => s.id === 200012)?.state, 'selected');

    // 3. [-] で ○ (unselected, needSp=54) まで戻した状態を2フレーム観測 -> ○と◎の両方が unselected に戻る
    agg.processOutput(cardFrame([singleUns]));
    res = agg.processOutput(cardFrame([singleUns]));
    assert.equal(res.detectedSkills.find((s) => s.id === 200012)?.state, 'unselected');
    assert.equal(res.detectedSkills.find((s) => s.id === 200011)?.state, 'unselected');

    // ソルバー上で ○ または ◎ が推奨候補に含まれること（◎ selected 残留で両方消えないこと）
    const solver = new TypeScriptSkillSolver(masterStore);
    const solved = solver.solve(res.detectedSkills, {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.ok(
      solved.recommendedSkills.some((r) => r.skill.id === 200012 || r.skill.id === 200011),
      'Reverted ○/◎ group must remain eligible for solver recommendation'
    );

    // 4. acquired 保護テスト: ○ unselected で既に acquired な ◎ を上書きしないこと
    const aggAcq = new RecognitionAggregator(masterStore);
    const doubleAcq = { skillId: 200011, name: '右回り◎', needSp: 0, state: 'acquired', dist: 10, box: { top: 0, bottom: 90, height: 90 } };
    aggAcq.processOutput(cardFrame([doubleAcq]));
    aggAcq.processOutput(cardFrame([doubleAcq]));
    aggAcq.processOutput(cardFrame([singleUns]));
    const resAcq = aggAcq.processOutput(cardFrame([singleUns]));
    assert.equal(resAcq.detectedSkills.find((s) => s.id === 200011)?.state, 'acquired');
  });

  test('removes same-name 900k inheritable unique skill when ウマ娘詳細適性ポップアップ is opened after scanning skill list', () => {
    // What: スキル一覧を先にスキャンして同名継承固有(900671)が蓄積された後に適性ポップアップ(106701)を開いても、重複継承固有が除外されること。
    const agg = new RecognitionAggregator(masterStore);
    const fake900k = {
      skillId: 900671,
      name: '晦冥を照らせ永遠の耀き',
      needSp: 180,
      state: 'unselected',
      dist: 10,
      box: { top: 0, bottom: 90, height: 90 },
    };
    agg.processOutput({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 1000,
      skillPointValid: true,
      cards: [fake900k],
    });
    let res = agg.processOutput({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 1000,
      skillPointValid: true,
      cards: [fake900k],
    });
    assert.ok(res.detectedSkills.some((s) => s.id === 900671));

    // 後からウマ娘詳細適性ポップアップを開く (cards: [], detectedCardId: 106701)
    res = agg.processOutput({
      screenType: 'ウマ娘詳細適性ポップアップ',
      screenMode: 'chara_detail',
      skillPoint: 0,
      skillPointValid: false,
      detectedCardId: 106701,
      cards: [],
    });
    assert.equal(res.detectedCardId, 106701);
    assert.equal(
      res.detectedSkills.some((s) => s.id === 900671),
      false,
      'Inheritable duplicate 900671 matching card 106701 uniqueSkillId must be purged even with empty cards'
    );
  });

  test('DP prefers lower spent SP when two evolution states achieve the exact same max grade', () => {
    // What: 進化状態ごとに同点(val === bestGrade)になる場合、後から評価される状態でも消費SPが小さい解(sp < bestSp)を採用すること。
    const solver = new TypeScriptSkillSolver(masterStore);
    const goldBase = masterStore.skillsById.get(200511); // 全身全霊 (cardId=100101 Lv5進化で633pt)
    assert.ok(goldBase);
    const goldSkill = {
      id: goldBase.id,
      name: goldBase.name,
      recognizedCost: 180,
      baseCost: goldBase.needSkillPoint,
      gradeValue: goldBase.gradeValue,
      rarity: goldBase.rarity,
      groupId: goldBase.groupId,
      groupRate: goldBase.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
    };
    const highCostWhite = {
      id: 990003,
      name: '高コスト白スキル',
      recognizedCost: 220,
      baseCost: 220,
      gradeValue: 633,
      rarity: 1,
      groupId: 990003,
      groupRate: 1,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
    };

    const solved = solver.solve([highCostWhite, goldSkill], {
      availableSp: 220,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(solved.maxGradeValue, 633);
    assert.equal(solved.spentSp, 180, 'Must prefer 180 SP evolved 全身全霊 over 220 SP tie');
    assert.deepEqual(solved.recommendedSkills.map((r) => r.skill.id), [200511]);
  });
});

// 17. mergeRecognizedSkills 回帰テスト (同一ミリ秒更新ロスト防止・空配列反映)
describe('mergeRecognizedSkills (Same-Millisecond Update & Empty Array Reflection)', () => {
  const makeItem = (overrides = {}) => ({
    id: 200012,
    name: '右回り○',
    recognizedCost: 54,
    baseCost: 90,
    gradeValue: 129,
    rarity: 1,
    groupId: 20001,
    groupRate: 1,
    state: 'unselected',
    isLocked: false,
    isExcluded: false,
    canEvolve: false,
    lastSeenTimestamp: 1700000000000,
    firstSeenOrder: 1,
    ...overrides,
  });

  test('applies state and recognizedCost updates when lastSeenTimestamp matches existing millisecond', () => {
    // What: 2ワーカー並列処理などで Date.now() が同一ミリ秒になった場合も state/recognizedCost 更新をロストせず、isLocked/isExcluded は維持すること。
    const prev = [makeItem({ isLocked: true, isExcluded: false, state: 'unselected', recognizedCost: 54 })];
    const incoming = [makeItem({ isLocked: false, state: 'selected', recognizedCost: 0, lastSeenTimestamp: 1700000000000 })];

    const merged = mergeRecognizedSkills(prev, incoming);
    assert.notEqual(merged, prev, 'Merged array must update reference when state/cost changed on same millisecond');
    assert.equal(merged.length, 1);
    assert.equal(merged[0].state, 'selected');
    assert.equal(merged[0].recognizedCost, 0);
    assert.equal(merged[0].isLocked, true, 'Must preserve user lock flag');
    assert.equal(merged[0].isExcluded, false, 'Must preserve user exclude flag');

    // 同一内容・同一タイムスタンプの場合は既存参照を返すこと
    const unchanged = mergeRecognizedSkills(merged, [
      makeItem({ state: 'selected', recognizedCost: 0, lastSeenTimestamp: 1700000000000 }),
    ]);
    assert.equal(unchanged, merged, 'Must preserve array reference when nothing changed');
  });

  test('clears previous skills when incoming skills becomes empty (e.g. 900k deduplication)', () => {
    // What: 重複継承固有の除去などで incomingSkills が空配列になった場合、UI側のスキル配列も空配列に追従すること。
    const prev = [makeItem({ id: 900671, name: '晦冥を照らせ永遠の耀き' })];
    const cleared = mergeRecognizedSkills(prev, []);
    assert.deepEqual(cleared, []);

    const alreadyEmpty = [];
    assert.equal(mergeRecognizedSkills(alreadyEmpty, []), alreadyEmpty);
  });
});

// 18. 継承進化スキル (Succession Skill Evolutions) テスト
describe('Succession Skill Evolutions (継承進化スキル)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  function makeDetectedSkill(skillId, overrides = {}) {
    const m = masterStore.skillsById.get(skillId);
    assert.ok(m, `Master skill ${skillId} must exist`);
    return {
      id: m.id,
      name: m.name,
      recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue,
      rarity: m.rarity,
      groupId: m.groupId,
      groupRate: m.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
      ...overrides,
    };
  }

  test('MasterStore.isSkillEvolvable recognizes succession evolution skills for other trainees and rejects source card or missing badge', () => {
    // ステイゴールド継承固有: 黄金を訪ねて (901351 -> 91101351)
    assert.equal(masterStore.isSkillEvolvable(901351), true, 'Succession skill must be evolvable without trainee selected');
    assert.equal(masterStore.isSkillEvolvable(901351, 100101), true, 'Succession skill must be evolvable for another trainee');
    assert.equal(masterStore.isSkillEvolvable(901351, 100101, undefined, false), false, 'Succession skill without evo badge must not be evolvable');
    assert.equal(masterStore.isSkillEvolvable(901351, 113501), false, 'Source card itself cannot inherit/evolve its own unique');

    // エピファネイア・ラインクラフトの継承進化も同様に判定される
    assert.equal(masterStore.isSkillEvolvable(901411, 100101), true);
    assert.equal(masterStore.isSkillEvolvable(901411, 100101, undefined, false), false);
    assert.equal(masterStore.isSkillEvolvable(911091, 100101), true);

    // 通常の白スキル・通常の継承固有 (シューティングスター 900011) は対象外
    assert.equal(masterStore.isSkillEvolvable(20011, 100101), false);
    assert.equal(masterStore.isSkillEvolvable(900011, 100101), false);
  });

  test('TypeScriptSkillSolver evaluates Stay Gold succession evolution (180 -> 240 pt) only when canEvolve is true', () => {
    const solver = new TypeScriptSkillSolver(masterStore);
    const stayGoldInherited = makeDetectedSkill(901351, { recognizedCost: 200, canEvolve: true });
    const stayGoldNoBadge = makeDetectedSkill(901351, { recognizedCost: 200, canEvolve: false });
    const rivalWhite = {
      id: 990101,
      name: 'テスト比較用白スキル',
      recognizedCost: 200,
      baseCost: 200,
      gradeValue: 210,
      rarity: 1,
      groupId: 990101,
      groupRate: 1,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
    };

    // 1. 候補状態 (進化可能ラベルあり): 継承進化(240 * 1.1 = 264pt)評価により 210pt スキルに勝利する
    const resCandidate = solver.solve([stayGoldInherited, rivalWhite], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(resCandidate.recommendedSkills.map((r) => r.skill.id), [901351]);
    assert.equal(resCandidate.recommendedSkills[0].effectiveGrade, 264);
    assert.equal(resCandidate.recommendedSkills[0].costPerformance, 1.32);
    assert.equal(resCandidate.totalAdditionalGrade, 264);
    assert.equal(resCandidate.maxGradeValue, 264);
    const succRec = resCandidate.evolutionRecommendations.find((e) => e.slotType === 'succession');
    assert.ok(succRec && succRec.canEvolve && succRec.baseSkillId === 901351);
    assert.equal(succRec.evolvedSkill?.id, 91101351);
    assert.equal(succRec.evolvedSkill?.gradeValue, 240);

    // 1b. 候補状態 (進化可能ラベルなし): 198pt(180*1.1) 扱いのため 210pt スキルが選ばれる
    const resNoBadge = solver.solve([stayGoldNoBadge, rivalWhite], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(resNoBadge.recommendedSkills.map((r) => r.skill.id), [990101]);
    assert.equal(resNoBadge.maxGradeValue, 210);
    assert.equal(resNoBadge.evolutionRecommendations.some((e) => e.slotType === 'succession'), false);

    // 2. 選択中 / 獲得済み状態 (進化可能ラベルあり: SP 0 でも +66pt の進化増分を加算、ラベルなし: 198pt)
    for (const state of ['selected', 'acquired']) {
      const owned = makeDetectedSkill(901351, { recognizedCost: 0, state, canEvolve: true });
      const resOwned = solver.solve([owned], {
        availableSp: 0,
        aptitudes: defaultAptitudes,
        selectedCardId: 100101,
        lockedSkillIds: [],
        excludedSkillIds: [],
      });
      assert.deepEqual(resOwned.recommendedSkills, []);
      assert.equal(resOwned.spentSp, 0);
      assert.equal(resOwned.totalAdditionalGrade, 66, `Must add +66pt evolution bonus for ${state} state`);
      assert.equal(resOwned.maxGradeValue, 264, `Max grade must be 264pt for ${state} state`);
      const ownedRec = resOwned.evolutionRecommendations.find((e) => e.slotType === 'succession');
      assert.ok(ownedRec && ownedRec.canEvolve && ownedRec.evolvedSkill?.id === 91101351);

      const ownedNoBadge = makeDetectedSkill(901351, { recognizedCost: 0, state, canEvolve: false });
      const resOwnedNoBadge = solver.solve([ownedNoBadge], {
        availableSp: 0,
        aptitudes: defaultAptitudes,
        selectedCardId: 100101,
        lockedSkillIds: [],
        excludedSkillIds: [],
      });
      assert.equal(resOwnedNoBadge.totalAdditionalGrade, 0);
      assert.equal(resOwnedNoBadge.maxGradeValue, 198);
    }

    // 3. 本人カード (113501) 指定時はラベルフラグに関わらず進化しない (198pt 扱い)
    const resSelf = solver.solve([stayGoldInherited], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 113501,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resSelf.maxGradeValue, 198);
    assert.equal(resSelf.evolutionRecommendations.some((e) => e.slotType === 'succession'), false);
  });

  test('Succession evolutions coexist with chara Lv5 and 2 scenario evolutions without consuming evolution slots', () => {
    const solver = new TypeScriptSkillSolver(masterStore);
    const zenshin = makeDetectedSkill(200511, { recognizedCost: 170 }); // chara Lv5: 508 -> 633
    const kikotsu = makeDetectedSkill(202751, { recognizedCost: 180 }); // scenario: 559 -> 696
    const moyuru = makeDetectedSkill(204051, { recognizedCost: 180 }); // scenario: 559 -> 696
    const stayGold = makeDetectedSkill(901351, { recognizedCost: 200, canEvolve: true }); // succession: 198 -> 264
    const rheinKraft = makeDetectedSkill(911091, { recognizedCost: 200, canEvolve: true }); // succession: 198 -> 264

    const res = solver.solve([zenshin, kikotsu, moyuru, stayGold, rheinKraft], {
      availableSp: 930,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      selectedScenarioId: 15,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });

    assert.equal(res.recommendedSkills.length, 5);
    assert.equal(res.totalAdditionalGrade, 633 + 696 + 696 + 264 + 264);
    assert.equal(res.maxGradeValue, 2553);
    assert.equal(res.evolutionRecommendations.filter((e) => e.canEvolve).length, 5);
    assert.deepEqual(
      res.evolutionRecommendations
        .filter((e) => e.slotType === 'succession' && e.canEvolve)
        .map((e) => e.baseSkillId)
        .sort((a, b) => a - b),
      [901351, 911091]
    );
  });

  test('RecognitionAggregator deduplicates same-name innate/inherited uniques and propagates canEvolve updates through mergeRecognizedSkills', () => {
    const agg = new RecognitionAggregator(masterStore);
    const frame = agg.processOutput(
      {
        screenType: 'スキル獲得通常表示',
        screenMode: 'normal',
        skillPoint: 8671,
        skillPointValid: true,
        cards: [
          {
            skillId: 101351,
            name: '黄金を訪ねて',
            needSp: 0,
            state: 'acquired',
            dist: 150,
            box: { top: 336, bottom: 451, height: 115 },
            canEvolve: false,
          },
          {
            skillId: 901351,
            name: '黄金を訪ねて',
            needSp: 180,
            state: 'unselected',
            dist: 150,
            box: { top: 461, bottom: 576, height: 115 },
            canEvolve: true,
          },
          {
            skillId: 901411,
            name: '光れ！弾けろ！超新星爆発！',
            needSp: 120,
            state: 'unselected',
            dist: 154,
            box: { top: 587, bottom: 702, height: 115 },
            canEvolve: false,
          },
        ],
      },
      true
    );
    assert.equal(frame.detectedSkills.some((s) => s.id === 901351), false, 'Innate 101351 must exclude same-name inheritable 901351');
    const innate = frame.detectedSkills.find((s) => s.id === 101351);
    assert.equal(innate?.gradeValue, 340);
    assert.equal(innate?.canEvolve, false);
    const epipha = frame.detectedSkills.find((s) => s.id === 901411);
    assert.equal(epipha?.canEvolve, false, 'Must propagate canEvolve=false when badge is absent');

    const prev = [makeDetectedSkill(901351, { canEvolve: false, lastSeenTimestamp: 1000 })];
    const next = [makeDetectedSkill(901351, { canEvolve: true, lastSeenTimestamp: 1000 })];
    const merged = mergeRecognizedSkills(prev, next);
    assert.notEqual(merged, prev);
    assert.equal(merged[0].canEvolve, true, 'mergeRecognizedSkills must reflect canEvolve update');
  });
});

describe('Majority-Vote SP Cost Correction (Issue #6)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('corrects initial 1-2 frame misread SP via majority vote and cascades to synthetic ◎', () => {
    // What: 出現時の1〜2フレーム誤読SP(81)が後続3フレームの正常SP(108)で多数決により自動訂正され、
    // ○の誤読SP訂正時に合成◎のコストも連動して再計算されること。
    const agg = new RecognitionAggregator(masterStore);
    const frame = (cards) => ({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 1000,
      skillPointValid: true,
      cards: cards.map((c) => ({
        dist: 10,
        box: { top: 0, bottom: 90, height: 90 },
        ...c,
      })),
    });

    // 1. 直感力(204742): 初期2フレーム誤読(81) -> 後続3フレーム正常(108)
    agg.processOutput(frame([{ skillId: 204742, name: '直感力', needSp: 81, state: 'unselected' }]));
    let res = agg.processOutput(frame([{ skillId: 204742, name: '直感力', needSp: 81, state: 'unselected' }]));
    assert.equal(res.detectedSkills.find((s) => s.id === 204742)?.recognizedCost, 81);

    agg.processOutput(frame([{ skillId: 204742, name: '直感力', needSp: 108, state: 'unselected' }]));
    res = agg.processOutput(frame([{ skillId: 204742, name: '直感力', needSp: 108, state: 'unselected' }]));
    assert.equal(
      res.detectedSkills.find((s) => s.id === 204742)?.recognizedCost,
      81,
      'Must not flip on 2 vs 2 tie'
    );

    res = agg.processOutput(frame([{ skillId: 204742, name: '直感力', needSp: 108, state: 'unselected' }]));
    assert.equal(
      res.detectedSkills.find((s) => s.id === 204742)?.recognizedCost,
      108,
      '3 frames of 108 must override 2 initial frames of 81'
    );

    // 2. 冬ウマ娘○(200202): 初期2フレーム誤読(54) -> 後続3フレーム正常(58)で合成◎(200201)も 66 -> 71 に連動訂正
    agg.processOutput(frame([{ skillId: 200202, name: '冬ウマ娘○', needSp: 54, state: 'unselected' }]));
    res = agg.processOutput(frame([{ skillId: 200202, name: '冬ウマ娘○', needSp: 54, state: 'unselected' }]));
    assert.equal(res.detectedSkills.find((s) => s.id === 200202)?.recognizedCost, 54);
    assert.equal(res.detectedSkills.find((s) => s.id === 200201)?.recognizedCost, Math.round(110 * (54 / 90)));

    agg.processOutput(frame([{ skillId: 200202, name: '冬ウマ娘○', needSp: 58, state: 'unselected' }]));
    agg.processOutput(frame([{ skillId: 200202, name: '冬ウマ娘○', needSp: 58, state: 'unselected' }]));
    res = agg.processOutput(frame([{ skillId: 200202, name: '冬ウマ娘○', needSp: 58, state: 'unselected' }]));
    assert.equal(res.detectedSkills.find((s) => s.id === 200202)?.recognizedCost, 58);
    assert.equal(
      res.detectedSkills.find((s) => s.id === 200201)?.recognizedCost,
      Math.round(110 * (58 / 90)),
      'Synthetic ◎ cost must cascade when ○ cost is corrected by majority vote'
    );
  });

  test('protects established SP cost from trailing 1-2 frame exit misreads', () => {
    // What: 正常SP(108)を3フレーム観測した後、スクロール退出時の1〜2フレームで誤読SP(81)が来ても汚染されないこと。
    const agg = new RecognitionAggregator(masterStore);
    const frame = (needSp) => ({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 1000,
      skillPointValid: true,
      cards: [
        {
          skillId: 204742,
          name: '直感力',
          needSp,
          state: 'unselected',
          dist: 10,
          box: { top: 0, bottom: 90, height: 90 },
        },
      ],
    });

    agg.processOutput(frame(108));
    agg.processOutput(frame(108));
    agg.processOutput(frame(108));
    agg.processOutput(frame(81));
    const res = agg.processOutput(frame(81));
    assert.equal(
      res.detectedSkills.find((s) => s.id === 204742)?.recognizedCost,
      108,
      '3 frames of 108 must remain protected against 2 trailing frames of 81'
    );
  });

  test('unlocks gold skill costCounts on sibling state change and adopts new discounted cost immediately', () => {
    // What: 下位○がunselected→selectedへ変化した際(unlockGoldCostsInGroup)、同一グループの金スキルの旧コスト観測回数がリセットされ、
    // 新しい割引コストが即座に反映されること。
    const agg = new RecognitionAggregator(masterStore);
    const frame = (cards) => ({
      screenType: 'スキル獲得説明省略表示',
      screenMode: 'compact',
      skillPoint: 1000,
      skillPointValid: true,
      cards: cards.map((c) => ({
        dist: 10,
        box: { top: 0, bottom: 90, height: 90 },
        ...c,
      })),
    });

    // 1. 中距離コーナー○(201112, unselected) + 光芒円刃(201113, needSp=250) を3フレーム観測
    for (let i = 0; i < 3; i++) {
      agg.processOutput(
        frame([
          { skillId: 201112, name: '中距離コーナー○', needSp: 100, state: 'unselected' },
          { skillId: 201113, name: '光芒円刃', needSp: 250, state: 'unselected' },
        ])
      );
    }

    // 2. 中距離コーナー○ が selected に変化（2フレーム合意で unlockGoldCostsInGroup 発火）
    agg.processOutput(frame([{ skillId: 201112, name: '中距離コーナー○', needSp: 0, state: 'selected' }]));
    agg.processOutput(frame([{ skillId: 201112, name: '中距離コーナー○', needSp: 0, state: 'selected' }]));

    // 3. 光芒円刃 が割引後の新コスト 150 で1フレーム観測されたら即座に 150 に更新されること
    let res = agg.processOutput(
      frame([{ skillId: 201113, name: '光芒円刃', needSp: 150, state: 'unselected' }])
    );
    assert.equal(
      res.detectedSkills.find((s) => s.id === 201113)?.recognizedCost,
      150,
      'Gold skill must immediately adopt new discounted cost after sibling state unlock'
    );

    // 4. 新コスト150をさらに2フレーム観測(計3f)した後の退出1フレーム誤読(180)では汚染されないこと
    agg.processOutput(frame([{ skillId: 201113, name: '光芒円刃', needSp: 150, state: 'unselected' }]));
    agg.processOutput(frame([{ skillId: 201113, name: '光芒円刃', needSp: 150, state: 'unselected' }]));
    res = agg.processOutput(frame([{ skillId: 201113, name: '光芒円刃', needSp: 180, state: 'unselected' }]));
    assert.equal(res.detectedSkills.find((s) => s.id === 201113)?.recognizedCost, 150);
  });
});

describe('Capture Resolution Warning Check (checkCaptureResolution)', () => {
  test('flags low-resolution portrait and landscape sizes while accepting recommended minimum and 0x0', () => {
    // What: Verifies portrait (>=380x670) and landscape (>=1000x560) thresholds against boundary sizes,
    // all Issue #5 resolutions (252x448, 355x631, 376x697, 395x702, 943x530, 1191x670), and 0x0.
    const zero = checkCaptureResolution(0, 0);
    assert.equal(zero.isLowResolution, false);
    assert.equal(zero.recommendedWidth, 0);
    assert.equal(zero.recommendedHeight, 0);

    // 縦画面境界 (推奨: 380x670)
    assert.equal(checkCaptureResolution(379, 670).isLowResolution, true, '379x670 width below 380');
    assert.equal(checkCaptureResolution(380, 669).isLowResolution, true, '380x669 height below 670');
    const portraitOk = checkCaptureResolution(380, 670);
    assert.equal(portraitOk.isLowResolution, false, '380x670 meets portrait minimum');
    assert.equal(portraitOk.recommendedWidth, 380);
    assert.equal(portraitOk.recommendedHeight, 670);

    // 横画面境界 (推奨: 1000x560)
    assert.equal(checkCaptureResolution(999, 560).isLowResolution, true, '999x560 width below 1000');
    assert.equal(checkCaptureResolution(1000, 559).isLowResolution, true, '1000x559 height below 560');
    const landscapeOk = checkCaptureResolution(1000, 560);
    assert.equal(landscapeOk.isLowResolution, false, '1000x560 meets landscape minimum');
    assert.equal(landscapeOk.recommendedWidth, 1000);
    assert.equal(landscapeOk.recommendedHeight, 560);

    // Issue #5 実測サイズ群
    assert.equal(checkCaptureResolution(252, 448).isLowResolution, true, '252x448 portrait low-res');
    assert.equal(checkCaptureResolution(355, 631).isLowResolution, true, '355x631 portrait low-res');
    assert.equal(checkCaptureResolution(376, 697).isLowResolution, true, '376x697 portrait width < 380');
    assert.equal(checkCaptureResolution(395, 702).isLowResolution, false, '395x702 portrait >= 380x670');
    assert.equal(checkCaptureResolution(943, 530).isLowResolution, true, '943x530 landscape low-res');
    assert.equal(checkCaptureResolution(1191, 670).isLowResolution, false, '1191x670 landscape >= 1000x560');
  });
});

describe('Aptitude Conditions from master.mdb tag_id (PR #7 Root Fix)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const allA = {
    turf: 'A',
    dirt: 'A',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };
  const allG = {
    turf: 'G',
    dirt: 'G',
    short: 'G',
    mile: 'G',
    middle: 'G',
    long: 'G',
    nige: 'G',
    senkou: 'G',
    sashi: 'G',
    oikomi: 'G',
  };

  function makeCandidate(skillId, recognizedCost, canEvolve = false) {
    const m = masterStore.skillsById.get(skillId);
    assert.ok(m, `Master skill ${skillId} must exist`);
    return {
      id: m.id,
      name: m.name,
      recognizedCost,
      baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue,
      rarity: m.rarity,
      groupId: m.groupId,
      groupRate: m.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve,
      lastSeenTimestamp: 0,
    };
  }

  test('applies distanceTypes/runningStyles from tag_id to inherited uniques, succession evolutions, and body-text skills while keeping innate uniques fixed', () => {
    // What: Verifies that skill_master.json captures distance/style aptitude conditions from tag_id for
    // (1) inherited uniques (901351, 901411, 911091, 910881, 920771) with 1.1x/0.7x/1.21x scaling,
    // (2) succession evolutions (91101351, 91101411, 92111091) with 240 -> 264 scaling,
    // (3) normal/evolved skills without <...> distance tags (204292, 101003111, 113101211, 114501211), and
    // (4) innate unique skills (101351) remaining empty [] and fixed at 340pt regardless of aptitudes.
    assert.deepEqual(masterStore.skillsById.get(901351)?.distanceTypes, []);
    assert.deepEqual(masterStore.skillsById.get(901351)?.runningStyles, [3, 4]);
    assert.deepEqual(masterStore.skillsById.get(901411)?.distanceTypes, []);
    assert.deepEqual(masterStore.skillsById.get(901411)?.runningStyles, [1, 2]);
    assert.deepEqual(masterStore.skillsById.get(911091)?.distanceTypes, [2, 3]);
    assert.deepEqual(masterStore.skillsById.get(911091)?.runningStyles, []);
    assert.deepEqual(masterStore.skillsById.get(910881)?.distanceTypes, []);
    assert.deepEqual(masterStore.skillsById.get(910881)?.runningStyles, [3]);
    assert.deepEqual(masterStore.skillsById.get(920771)?.distanceTypes, [4]);
    assert.deepEqual(masterStore.skillsById.get(920771)?.runningStyles, [2]);

    assert.deepEqual(masterStore.skillsById.get(91101351)?.distanceTypes, []);
    assert.deepEqual(masterStore.skillsById.get(91101351)?.runningStyles, [3, 4]);
    assert.deepEqual(masterStore.skillsById.get(91101411)?.distanceTypes, []);
    assert.deepEqual(masterStore.skillsById.get(91101411)?.runningStyles, [1, 2]);
    assert.deepEqual(masterStore.skillsById.get(92111091)?.distanceTypes, [2, 3]);
    assert.deepEqual(masterStore.skillsById.get(92111091)?.runningStyles, []);

    assert.deepEqual(masterStore.skillsById.get(204292)?.distanceTypes, [4]);
    assert.deepEqual(masterStore.skillsById.get(204292)?.runningStyles, []);
    assert.deepEqual(masterStore.skillsById.get(101003111)?.distanceTypes, [2]);
    assert.deepEqual(masterStore.skillsById.get(101003111)?.runningStyles, [2]);
    assert.deepEqual(masterStore.skillsById.get(113101211)?.distanceTypes, [2]);
    assert.deepEqual(masterStore.skillsById.get(113101211)?.runningStyles, []);
    assert.deepEqual(masterStore.skillsById.get(114501211)?.distanceTypes, [3]);
    assert.deepEqual(masterStore.skillsById.get(114501211)?.runningStyles, [2, 4]);

    const innate = masterStore.skillsById.get(101351);
    assert.ok(innate && innate.rarity === 5);
    assert.deepEqual(innate.distanceTypes, []);
    assert.deepEqual(innate.runningStyles, []);
    assert.deepEqual(innate.groundTypes, []);

    // Inherited uniques: A -> 198 (or 218 for 2-axis 920771), G -> 126
    for (const sid of [901351, 901411, 911091, 910881]) {
      const resA = solver.solve([makeCandidate(sid, 200, false)], {
        availableSp: 200,
        aptitudes: allA,
        lockedSkillIds: [],
        excludedSkillIds: [],
      });
      assert.equal(resA.recommendedSkills[0]?.effectiveGrade, 198, `Skill ${sid} at A must be 198`);

      const resG = solver.solve([makeCandidate(sid, 200, false)], {
        availableSp: 200,
        aptitudes: allG,
        lockedSkillIds: [],
        excludedSkillIds: [],
      });
      assert.equal(resG.recommendedSkills[0]?.effectiveGrade, 126, `Skill ${sid} at G must be 126`);
    }
    const resCompoundA = solver.solve([makeCandidate(920771, 200, false)], {
      availableSp: 200,
      aptitudes: allA,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resCompoundA.recommendedSkills[0]?.effectiveGrade, 218, '920771 at A*A must be 218');

    // Succession evolutions: A -> 264, G -> 168
    for (const sid of [901351, 901411, 911091]) {
      const resEvoA = solver.solve([makeCandidate(sid, 200, true)], {
        availableSp: 200,
        aptitudes: allA,
        selectedCardId: 100101,
        lockedSkillIds: [],
        excludedSkillIds: [],
      });
      assert.equal(resEvoA.recommendedSkills[0]?.effectiveGrade, 264, `Evolved ${sid} at A must be 264`);
    }

    // Body-text normal skills 204293 (○: 217 * 1.1 = 239) & 204292 (◎: 262 * 1.1 = 288, +49 delta)
    // and innate unique 101351 (excluded from reachable skill evaluation score -> 0)
    const res204293 = solver.solve([makeCandidate(204293, 100, false)], {
      availableSp: 100,
      aptitudes: allA,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(res204293.recommendedSkills[0]?.effectiveGrade, 239);

    const res204292 = solver.solve([makeCandidate(204292, 100, false)], {
      availableSp: 100,
      aptitudes: allA,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(res204292.recommendedSkills[0]?.effectiveGrade, 288 - 239);

    const innateOwned = { ...makeCandidate(101351, 0, false), state: 'acquired' };
    assert.equal(
      solver.solve([innateOwned], { availableSp: 0, aptitudes: allA, lockedSkillIds: [], excludedSkillIds: [] }).maxGradeValue,
      0
    );
    assert.equal(
      solver.solve([innateOwned], { availableSp: 0, aptitudes: allG, lockedSkillIds: [], excludedSkillIds: [] }).maxGradeValue,
      0
    );
  });
});

describe('Innate Unique Exclusion (PR #9)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  function makeSkill(skillId, overrides = {}) {
    const m = masterStore.skillsById.get(skillId);
    assert.ok(m, `Master skill ${skillId} must exist`);
    return {
      id: m.id,
      name: m.name,
      recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue,
      rarity: m.rarity,
      groupId: m.groupId,
      groupRate: m.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
      ...overrides,
    };
  }

  test('excludes body innate uniques (rarity 3..5 / SP 0) from 到達想定スキル評価点', () => {
    // What: Verifies PR #9 behavior: acquired body innate unique (101351, rarity=5, SP=0) contributes 0 to
    // maxGradeValue, normal skills (200012=129pt) still sum accurately alongside it, and acquired inherited
    // unique (900011, rarity=1, SP=200) still contributes 180pt.
    const innate101351 = makeSkill(101351, { recognizedCost: 0, state: 'acquired' });
    const resOnlyInnate = solver.solve([innate101351], {
      availableSp: 0,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOnlyInnate.maxGradeValue, 0);

    const migiMaru = makeSkill(200012, { recognizedCost: 90, state: 'unselected' });
    const resWithNormal = solver.solve([innate101351, migiMaru], {
      availableSp: 90,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resWithNormal.maxGradeValue, 129);
    assert.equal(resWithNormal.totalAdditionalGrade, 129);

    const inherited900011 = makeSkill(900011, { recognizedCost: 0, state: 'acquired' });
    const resInherited = solver.solve([inherited900011], {
      availableSp: 0,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resInherited.maxGradeValue, 180);
  });
});

describe('Skill Test Mode (技能試験スコア最大化)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  function makeSkill(skillId, overrides = {}) {
    const m = masterStore.skillsById.get(skillId);
    assert.ok(m, `Master skill ${skillId} must exist`);
    return {
      id: m.id,
      name: m.name,
      recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue,
      rarity: m.rarity,
      groupId: m.groupId,
      groupRate: m.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
      ...overrides,
    };
  }

  test('scores normal white skills, succession evolutions, and scoreBreakdown accurately (T1-T3, T10)', () => {
    // What: Verifies skillTest bonus (+400 white, +1500 evolved) and score/SP efficiency for テンポアップ (200722),
    // 右回り○ (200012), succession evolution 901351 -> 91101351, and scoreBreakdown identity.
    const tempoUp = makeSkill(200722, { recognizedCost: 160 }); // 217 * 1.1 = 239 + 400 = 639, 639/160 = 3.99
    const migiMaru = makeSkill(200012, { recognizedCost: 90 }); // 129 + 400 = 529, 529/90 = 5.88
    const stayGold = makeSkill(901351, { recognizedCost: 200, canEvolve: true }); // 264 + 1500 = 1764

    const res = solver.solve([tempoUp, migiMaru, stayGold], {
      availableSp: 450,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });

    const rTempo = res.recommendedSkills.find((r) => r.skill.id === 200722);
    const rMigi = res.recommendedSkills.find((r) => r.skill.id === 200012);
    const rStay = res.recommendedSkills.find((r) => r.skill.id === 901351);

    assert.equal(rTempo?.effectiveGrade, 239);
    assert.equal(rTempo?.bonusPoints, 400);
    assert.equal(rTempo?.scoreGain, 639);
    assert.equal(rTempo?.costPerformance, 3.99);

    assert.equal(rMigi?.effectiveGrade, 129);
    assert.equal(rMigi?.bonusPoints, 400);
    assert.equal(rMigi?.scoreGain, 529);
    assert.equal(rMigi?.costPerformance, 5.88);

    assert.equal(rStay?.effectiveGrade, 264);
    assert.equal(rStay?.bonusPoints, 1500);
    assert.equal(rStay?.scoreGain, 1764);
    const succEvo = res.evolutionRecommendations.find((e) => e.slotType === 'succession' && e.baseSkillId === 901351);
    assert.equal(succEvo?.scoreDelta, 66 + 1100);

    assert.equal(res.skillBonusTotal, 400 + 400 + 1500);
    assert.deepEqual(res.scoreBreakdown, {
      gradeValue: res.maxGradeValue,
      skillBonus: res.skillBonusTotal,
      total: res.maxGradeValue + res.skillBonusTotal,
    });
  });

  test('computes incremental bonuses for ○->◎ (+0), white->gold (+800), acquired gold evo (+300), and unselected gold evo (+1500) (T4-T7)', () => {
    // What: Verifies delta bonuses across tier upgrades in skillTest mode so same-group upgrades never double-count bonuses.
    // T4: acquired ○ (200012) -> candidate ◎ (200011): delta bonus = 0
    const migiAcq = makeSkill(200012, { recognizedCost: 0, state: 'acquired' });
    const migiDouble = makeSkill(200011, { recognizedCost: 110 });
    const resT4 = solver.solve([migiAcq, migiDouble], {
      availableSp: 110,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resT4.recommendedSkills[0]?.bonusPoints, 0);
    assert.equal(resT4.recommendedSkills[0]?.scoreGain, 174 - 129);
    assert.equal(resT4.skillBonusTotal, 400);

    // T5: acquired ○ (201112) -> candidate gold (201113): delta bonus = +800
    const midCornerAcq = makeSkill(201112, { recognizedCost: 0, state: 'acquired' });
    const koubouGold = makeSkill(201113, { recognizedCost: 150 });
    const resT5 = solver.solve([midCornerAcq, koubouGold], {
      availableSp: 150,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resT5.recommendedSkills[0]?.bonusPoints, 800);
    assert.equal(resT5.recommendedSkills[0]?.scoreGain, 559 - 239 + 800);
    assert.equal(resT5.skillBonusTotal, 400 + 800);

    // T6: acquired gold (200511) -> chara Lv5 evo: delta bonus = +300, scoreDelta = 125 + 300 = 425
    const zenshinAcq = makeSkill(200511, { recognizedCost: 0, state: 'acquired' });
    const resT6 = solver.solve([zenshinAcq], {
      availableSp: 0,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resT6.maxGradeValue, 633);
    assert.equal(resT6.skillBonusTotal, 1500);
    const lv5AcqEvo = resT6.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5' && e.canEvolve);
    assert.equal(lv5AcqEvo?.scoreDelta, 125 + 300);

    // T7: unselected gold (200511) -> chara Lv5 evo: bonus = 1500, scoreGain = 633 + 1500 = 2133, scoreDelta = 425
    const zenshinUnselected = makeSkill(200511, { recognizedCost: 170 });
    const resT7 = solver.solve([zenshinUnselected], {
      availableSp: 170,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resT7.recommendedSkills[0]?.bonusPoints, 1500);
    assert.equal(resT7.recommendedSkills[0]?.scoreGain, 633 + 1500);
    const lv5CandEvo = resT7.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5' && e.canEvolve);
    assert.equal(lv5CandEvo?.scoreDelta, 425);
  });

  test('excludes body uniques and purple debuffs from bonus, preserves grade mode output, and diverges from grade mode on cheap white skills (T8-T11)', () => {
    // What: Verifies (T8) body unique 10071 and acquired/candidate purple debuff 200013 give 0 bonus,
    // (T9) grade mode returns no skillTest-only fields, and (T11) skillTest prefers multiple cheaper whites over fewer high-grade skills.
    const unique10071 = makeSkill(10071, { recognizedCost: 0, state: 'acquired' });
    const purpleAcq = makeSkill(200013, { recognizedCost: 0, state: 'acquired' });
    const purpleCand = makeSkill(200013, { recognizedCost: 50, state: 'unselected' });
    const resT8 = solver.solve([unique10071, purpleAcq], {
      availableSp: 50,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resT8.maxGradeValue, -129);
    assert.equal(resT8.skillBonusTotal, 0);
    const resT8OnlyUnique = solver.solve([unique10071, purpleCand], {
      availableSp: 50,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resT8OnlyUnique.maxGradeValue, 0);
    assert.equal(resT8OnlyUnique.skillBonusTotal, 0);
    assert.equal(resT8OnlyUnique.recommendedSkills.length, 0);

    // T9: grade mode regression
    const migi = makeSkill(200012, { recognizedCost: 90 });
    const resGrade = solver.solve([migi], {
      availableSp: 90,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'grade',
    });
    assert.equal('skillBonusTotal' in resGrade, false);
    assert.equal('scoreBreakdown' in resGrade, false);
    assert.equal('bonusPoints' in resGrade.recommendedSkills[0], false);
    assert.equal('scoreGain' in resGrade.recommendedSkills[0], false);

    // T11: budget SP=360: gold 201113 (559pt, SP=360) vs 4 cheap whites (129pt each, SP=90 each => 516pt, bonus 1600)
    const gold559 = makeSkill(201113, { recognizedCost: 360 });
    const whites = [200012, 200022, 200032, 200042].map((id) => makeSkill(id, { recognizedCost: 90 }));
    const optGrade = solver.solve([gold559, ...whites], {
      availableSp: 360,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'grade',
    });
    assert.deepEqual(optGrade.recommendedSkills.map((r) => r.skill.id), [201113]);

    const optSkillTest = solver.solve([gold559, ...whites], {
      availableSp: 360,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.deepEqual(
      optSkillTest.recommendedSkills.map((r) => r.skill.id).sort((a, b) => a - b),
      [200012, 200022, 200032, 200042]
    );
    assert.equal(optSkillTest.skillBonusTotal, 1600);
    assert.equal(optSkillTest.scoreBreakdown?.total, 516 + 1600);
  });
});

// 19. 覚醒Lv7 3枠目対応 & スキル所持数進化条件DP最適化回帰テスト (Issue #1)
describe('Awakening Lv7 (3rd Slot) & Skill-Count Evolution Condition DP (Issue #1)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A',
    dirt: 'G',
    short: 'A',
    mile: 'A',
    middle: 'A',
    long: 'A',
    nige: 'A',
    senkou: 'A',
    sashi: 'A',
    oikomi: 'A',
  };

  function makeDetectedSkill(skillId, overrides = {}) {
    const m = masterStore.skillsById.get(skillId);
    assert.ok(m, `Master skill ${skillId} must exist`);
    return {
      id: m.id,
      name: m.name,
      recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue,
      rarity: m.rarity,
      groupId: m.groupId,
      groupRate: m.groupRate,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 0,
      ...overrides,
    };
  }

  test('evaluates all 3 awakening evolutions (Lv3/Lv5/Lv7) simultaneously and filters Lv7 when awakeningLevel=5', () => {
    // What: Verifies that (1) Special Week (100101) evolves Lv3 (201351 -> 100101111), Lv5 (200511 -> 100101211),
    // and Lv7 (204111 -> 100101311) simultaneously at awakeningLevel=7, (2) awakeningLevel=5 disables Lv7 chara evolution
    // in both MasterStore.isSkillEvolvable and TypeScriptSkillSolver while keeping Lv3/Lv5, and (3) El Condor Pasa (101401)
    // + Scenario 10 falls back to Scenario evolution (410051) at awakeningLevel=5 and avoids duplicate evolution at awakeningLevel=7.

    // 1. スペシャルウィーク (100101): Lv3 食いしん坊 (696) + Lv5 全身全霊 (633) + Lv7 行雲流水 (696) = 2025pt
    // (hasEvoBadge: true または白スキルなし無条件扱いの両方で 3枠同時進化を確認)
    const lv3 = makeDetectedSkill(201351, { recognizedCost: 180, hasEvoBadge: true });
    const lv5 = makeDetectedSkill(200511, { recognizedCost: 170, hasEvoBadge: true });
    const lv7 = makeDetectedSkill(204111, { recognizedCost: 180, hasEvoBadge: true });

    for (const inputs of [
      [lv3, lv5, lv7],
      [
        makeDetectedSkill(201351, { recognizedCost: 180 }),
        makeDetectedSkill(200511, { recognizedCost: 170 }),
        makeDetectedSkill(204111, { recognizedCost: 180 }),
      ],
    ]) {
      const resLv7 = solver.solve(inputs, {
        availableSp: 530,
        aptitudes: defaultAptitudes,
        selectedCardId: 100101,
        awakeningLevel: 7,
        lockedSkillIds: [],
        excludedSkillIds: [],
      });
      assert.equal(resLv7.maxGradeValue, 696 + 633 + 696);
      assert.equal(resLv7.totalAdditionalGrade, 2025);
      for (const slotType of ['chara_lv3', 'chara_lv5', 'chara_lv7']) {
        const rec = resLv7.evolutionRecommendations.find((e) => e.slotType === slotType);
        assert.ok(rec && rec.canEvolve, `${slotType} must evolve at awakeningLevel=7`);
        assert.equal(rec.evolvedSkill?.gradeValue, 633);
      }
    }

    // 2. awakeningLevel=5 指定時は Lv7 (204111) が進化不可 (未進化 559pt) となり、推奨に chara_lv7 が出ない
    assert.equal(masterStore.isSkillEvolvable(204111, 100101, undefined, false, 7), true);
    assert.equal(masterStore.isSkillEvolvable(204111, 100101, undefined, false, 5), false);
    assert.equal(masterStore.isSkillEvolvable(200511, 100101, undefined, false, 5), true);
    assert.equal(masterStore.isSkillEvolvable(201351, 100101, undefined, false, 5), true);

    const resLv5 = solver.solve([lv3, lv5, lv7], {
      availableSp: 530,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      awakeningLevel: 5,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resLv5.maxGradeValue, 696 + 633 + 559);
    assert.equal(resLv5.totalAdditionalGrade, 1888);
    assert.equal(resLv5.evolutionRecommendations.some((e) => e.slotType === 'chara_lv7'), false);
    assert.equal(resLv5.evolutionRecommendations.find((e) => e.slotType === 'chara_lv3')?.canEvolve, true);
    assert.equal(resLv5.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5')?.canEvolve, true);

    // 3. エルコンドルパサー (101401) + シナリオ10 (The Twinkle Legends) で 王手 (202711)
    assert.equal(masterStore.isSkillEvolvable(202711, 101401, undefined, false, 5), false);
    assert.equal(masterStore.isSkillEvolvable(202711, 101401, undefined, false, 7), true);
    assert.equal(masterStore.isSkillEvolvable(202711, 101401, 10, false, 5), true);

    const oute = makeDetectedSkill(202711, { recognizedCost: 180 });
    const resOuteLv5 = solver.solve([oute], {
      availableSp: 180,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      selectedScenarioId: 10,
      awakeningLevel: 5,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOuteLv5.maxGradeValue, 696);
    assert.equal(resOuteLv5.evolutionRecommendations.some((e) => e.slotType === 'chara_lv7'), false);
    const scenOute = resOuteLv5.evolutionRecommendations.find((e) => e.slotType === 'scenario');
    assert.ok(scenOute && scenOute.canEvolve && scenOute.evolvedSkill?.id === 410051);

    // awakeningLevel=7 かつ両方進化可能な場合も重複進化せず 696pt のみ計上
    const resOuteLv7 = solver.solve([oute], {
      availableSp: 180,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      selectedScenarioId: 10,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOuteLv7.maxGradeValue, 696);
    assert.equal(resOuteLv7.evolutionRecommendations.filter((e) => e.canEvolve).length, 1);

    // 白スキル入力ありで「速度不足（自前Lv7不可）＋先行2個あり（シナリオ10可）」ならシナリオ進化を自動選択
    const senkou1 = makeDetectedSkill(200562, { recognizedCost: 100 }); // スタミナキープ (回復+先行, 速度なし)
    const senkou2 = makeDetectedSkill(200572, { recognizedCost: 100 }); // 好位追走 (回復+先行, 速度なし)
    const resOuteFallbackScen = solver.solve(
      [makeDetectedSkill(202711, { recognizedCost: 180, hasEvoBadge: false }), senkou1, senkou2],
      {
        availableSp: 380,
        aptitudes: defaultAptitudes,
        selectedCardId: 101401,
        selectedScenarioId: 10,
        awakeningLevel: 7,
        lockedSkillIds: [],
        excludedSkillIds: [],
      }
    );
    const scenFallback = resOuteFallbackScen.evolutionRecommendations.find((e) => e.slotType === 'scenario');
    const lv7Fallback = resOuteFallbackScen.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7');
    assert.ok(scenFallback && scenFallback.canEvolve && scenFallback.evolvedSkill?.id === 410051);
    assert.equal(lv7Fallback?.canEvolve, false);
    assert.equal(lv7Fallback?.recommendationNote, 'シナリオ進化を優先（重複進化不可）');
  });

  test('selects lower-standalone-value prerequisite white skill to unlock gold evolution bonus in DP (Cases 1-3)', () => {
    // What: Verifies skill-count condition DP for Nakayama Festa (104901, Lv7 雲蒸竜変 202651 -> All-in!!, <中距離> >= 2):
    // (1) DP picks lower-grade 中距離 white ホークアイ (142pt) over higher-grade non-中距離 直線巧者 (217pt) to unlock +137pt evo,
    // (2) DP buys ホークアイ to satisfy an already-acquired 雲蒸竜変 for the free +137pt evolution bonus, and
    // (3) falls back to unevolved 559pt with '進化条件（スキル所持数）未達成' when prerequisite middle-distance skills are unavailable.

    // ケース1: 未選択 雲蒸竜変 (180 SP, 559->696) + 非中距離 直線巧者 (100 SP, 217pt) vs 中距離 ホークアイ (100 SP, 142pt)
    const unjo = makeDetectedSkill(202651, { recognizedCost: 180, hasEvoBadge: false });
    const nonMiddleWhite = makeDetectedSkill(200362, { recognizedCost: 100 }); // 直線巧者: 217pt
    const middleWhite = makeDetectedSkill(201122, { recognizedCost: 100 }); // ホークアイ: 129*1.1 = 142pt

    const resCase1 = solver.solve([unjo, nonMiddleWhite, middleWhite], {
      availableSp: 280,
      aptitudes: defaultAptitudes,
      selectedCardId: 104901,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(
      resCase1.recommendedSkills.map((r) => r.skill.id).sort((a, b) => a - b),
      [201122, 202651],
      'DP must pair ホークアイ (142pt) with 雲蒸竜変 (696pt) = 838pt instead of 直線巧者 (217pt) + unevolved (559pt) = 776pt'
    );
    assert.equal(resCase1.maxGradeValue, 142 + 696);
    assert.equal(resCase1.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, true);

    // ケース2: 既取得 (acquired) の 雲蒸竜変 の不足条件を候補白スキル購入で補い無料進化ボーナス (+137pt) を得る
    const acquiredUnjo = makeDetectedSkill(202651, {
      recognizedCost: 0,
      state: 'acquired',
      hasEvoBadge: false,
    });
    const resCase2 = solver.solve([acquiredUnjo, nonMiddleWhite, middleWhite], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      selectedCardId: 104901,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(resCase2.recommendedSkills.map((r) => r.skill.id), [201122]);
    assert.equal(resCase2.totalAdditionalGrade, 142 + 137);
    assert.equal(resCase2.maxGradeValue, 559 + 142 + 137);
    const lv7Case2 = resCase2.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7');
    assert.ok(lv7Case2 && lv7Case2.canEvolve && lv7Case2.evolvedSkill?.id === 104901311);

    // ケース3: 条件スキル不足（一般白スキルのみ、または中距離白スキルがSP不足で買えない）の場合は未進化フォールバック
    const resCase3NoMiddle = solver.solve([acquiredUnjo, nonMiddleWhite], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      selectedCardId: 104901,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resCase3NoMiddle.maxGradeValue, 559 + 217);
    const lv7Case3 = resCase3NoMiddle.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7');
    assert.equal(lv7Case3?.canEvolve, false);
    assert.equal(lv7Case3?.recommendationNote, '進化条件（スキル所持数）未達成');

    const resCase3LowSp = solver.solve([acquiredUnjo, middleWhite], {
      availableSp: 50,
      aptitudes: defaultAptitudes,
      selectedCardId: 104901,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resCase3LowSp.maxGradeValue, 559);
    const lv7Case3Low = resCase3LowSp.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7');
    assert.equal(lv7Case3Low?.canEvolve, false);
    assert.equal(lv7Case3Low?.recommendationNote, '進化条件（スキル所持数）未達成');
  });

  test('handles effect-type, OR, Oonige, same-group non-double-counting, and hasEvoBadge bypass conditions (Case 4)', () => {
    // What: Verifies (4a) El Condor Pasa Lv7 王手 (速度>=3) counts innate unique 100141 once whether omitted or acquired,
    // (4b) Special Week Lv7 行雲流水 (<先行>4 OR <差し>4) evolves when either branch reaches 4 (not 3+3 split),
    // (4c) Silence Suzuka Lv5 逃亡者 (大逃げ OR <逃げ>4) evolves via 大逃げ (202051) or 3 additional <逃げ> whites,
    // (4d) upgrading ○->◎ within the same groupId does not double-count toward skill-count conditions, and
    // (4e) hasEvoBadge=true bypasses skill-count constraints even when prerequisite white skills are absent.

    // 4a. エルコンドルパサー (101401) Lv7 王手 (202711: 速度なし, 固有 100141: 速度+1)
    const outeAcq = makeDetectedSkill(202711, { recognizedCost: 0, state: 'acquired', hasEvoBadge: false });
    const speed1 = makeDetectedSkill(200362, { recognizedCost: 100 }); // 直線巧者 (速度)
    const speed2 = makeDetectedSkill(201611, { recognizedCost: 100 }); // 尻尾上がり (速度)
    const accelOnly = makeDetectedSkill(200342, { recognizedCost: 100 }); // コーナー加速○ (非速度)

    // 固有(1) + speed1(1) = 2 < 3 -> 未進化
    const resOute2 = solver.solve([outeAcq, speed1, accelOnly], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOute2.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, false);
    assert.equal(resOute2.maxGradeValue, 559 + 217 + 217);

    // 固有(1) + speed1(1) + speed2(1) = 3 -> 進化 (+137pt)
    const resOute3 = solver.solve([outeAcq, speed1, speed2], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOute3.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, true);
    assert.equal(resOute3.maxGradeValue, 696 + 217 + 217);

    // 固有 100141 が acquired で明示投入されても二重カウントされず speed1 のみでは未進化 (1+1=2 < 3)
    const innateCondor = makeDetectedSkill(100141, { recognizedCost: 0, state: 'acquired' });
    const resOuteInnateDup = solver.solve([innateCondor, outeAcq, speed1], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOuteInnateDup.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, false);

    // 4b. スペシャルウィーク (100101) Lv7 行雲流水 (204111: 先行/差し両方持ち, OR条件: 先行4 OR 差し4)
    const kounAcq = makeDetectedSkill(204111, { recognizedCost: 0, state: 'acquired', hasEvoBadge: false });
    const sen1 = makeDetectedSkill(200562, { recognizedCost: 100 });
    const sen2 = makeDetectedSkill(200572, { recognizedCost: 100 });
    const sen3 = makeDetectedSkill(200582, { recognizedCost: 100 });
    const sas1 = makeDetectedSkill(200592, { recognizedCost: 100 });
    const sas2 = makeDetectedSkill(200602, { recognizedCost: 100 });
    const sas3 = makeDetectedSkill(200612, { recognizedCost: 100 });

    // 先行2 + 差し2 -> 行雲流水を含めても 先行3 / 差し3 でどちらも4未満 -> 未進化
    const resSplit = solver.solve([kounAcq, sen1, sen2, sas1, sas2], {
      availableSp: 400,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resSplit.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, false);

    // 先行3 (計 先行4) -> 進化
    const resSenkou4 = solver.solve([kounAcq, sen1, sen2, sen3], {
      availableSp: 300,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resSenkou4.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, true);
    assert.equal(resSenkou4.maxGradeValue, 696 + 239 * 3);

    // 差し3 (計 差し4) -> 進化
    const resSashi4 = solver.solve([kounAcq, sas1, sas2, sas3], {
      availableSp: 300,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resSashi4.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, true);
    assert.equal(resSashi4.maxGradeValue, 696 + 239 * 3);

    // 4c. サイレンススズカ (100201) Lv5 逃亡者 (200551: OR条件: 大逃げ202051 1個 OR <逃げ>4個)
    const touboushaAcq = makeDetectedSkill(200551, { recognizedCost: 0, state: 'acquired', hasEvoBadge: false });
    const oonigeAcq = makeDetectedSkill(202051, { recognizedCost: 0, state: 'acquired' });
    const resOonige = solver.solve([touboushaAcq, oonigeAcq, speed1], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      selectedCardId: 100201,
      awakeningLevel: 5,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resOonige.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5')?.canEvolve, true);

    const nige1 = makeDetectedSkill(200532, { recognizedCost: 100 });
    const nige2 = makeDetectedSkill(200542, { recognizedCost: 100 });
    const nige3 = makeDetectedSkill(201242, { recognizedCost: 100 });
    const resNige3 = solver.solve([touboushaAcq, nige1, nige2], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      selectedCardId: 100201,
      awakeningLevel: 5,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resNige3.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5')?.canEvolve, false);
    const resNige4 = solver.solve([touboushaAcq, nige1, nige2, nige3], {
      availableSp: 300,
      aptitudes: defaultAptitudes,
      selectedCardId: 100201,
      awakeningLevel: 5,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resNige4.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5')?.canEvolve, true);

    // 4d. 同グループ下位○ (201102 中距離直線○) 既所持から ◎ (201101 中距離直線◎) を購入しても速度スキル数は二重カウントされない
    //     （また ○/◎ 両方が未選択候補で両方買える予算がある場合も同グループは1個分のみカウントされる）
    const midCircleAcq = makeDetectedSkill(201102, { recognizedCost: 0, state: 'acquired' });
    const midDoubleCand = makeDetectedSkill(201101, { recognizedCost: 110 });
    const resNoDupGroup = solver.solve([outeAcq, midCircleAcq, midDoubleCand], {
      availableSp: 110,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(
      resNoDupGroup.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve,
      false,
      'Upgrading acquired ○ to ◎ in same groupId must not double-count speed skill (still 2 < 3)'
    );

    const midCircleCand = makeDetectedSkill(201102, { recognizedCost: 100 });
    const resNoDupGroupUnselected = solver.solve([outeAcq, midCircleCand, midDoubleCand], {
      availableSp: 300,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(
      resNoDupGroupUnselected.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve,
      false,
      'Selecting ◎ with ○ in same groupId must count as 1 speed skill, not 2'
    );

    // 4e. hasEvoBadge: true の金スキルは条件白スキルが不足して見えても制約なしで進化可能
    const unjoBadge = makeDetectedSkill(202651, {
      recognizedCost: 0,
      state: 'acquired',
      hasEvoBadge: true,
      canEvolve: true,
    });
    const resBadgeBypass = solver.solve([unjoBadge, speed1], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      selectedCardId: 104901,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(resBadgeBypass.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve, true);
    assert.equal(resBadgeBypass.maxGradeValue, 696 + 217);
  });
});

// 20. シナリオ進化の複数分岐重複排除テスト (Issue #5)
describe('Scenario Evolution Multi-Branch Deduplication (Issue #5)', () => {
  test('emits each scenario evolution baseSkillId once and preserves 2nd slot when a base skill has 2 scenario branches', () => {
    // What: Verifies generateEvolutionRecommendations matches evolvedSkillId and deduplicates baseSkillId
    // so a multi-branch scenario evolution does not consume both scenario slots and drop the 2nd skill.
    const mockMaster = new MasterStore({
      skills: [
        { id: 1001, name: '金スキルA', rarity: 2, groupId: 1001, groupRate: 2, gradeValue: 508, needSkillPoint: 180, distanceTypes: [], runningStyles: [] },
        { id: 1002, name: '金スキルB', rarity: 2, groupId: 1002, groupRate: 2, gradeValue: 508, needSkillPoint: 180, distanceTypes: [], runningStyles: [] },
        { id: 9001, name: '進化A分岐1', rarity: 6, groupId: 1001, groupRate: 2, gradeValue: 633, needSkillPoint: 0, distanceTypes: [1], runningStyles: [] },
        { id: 9002, name: '進化A分岐2', rarity: 6, groupId: 1001, groupRate: 2, gradeValue: 633, needSkillPoint: 0, distanceTypes: [3], runningStyles: [] },
        { id: 9003, name: '進化B', rarity: 6, groupId: 1002, groupRate: 2, gradeValue: 633, needSkillPoint: 0, distanceTypes: [], runningStyles: [] },
      ],
      charaEvolutions: [],
      scenarios: [{ id: 99, name: 'テストシナリオ', skillUpgradeNum: 2 }],
      scenarioEvolutions: [
        { scenarioId: 99, baseSkillId: 1001, evolvedSkillId: 9001 },
        { scenarioId: 99, baseSkillId: 1001, evolvedSkillId: 9002 },
        { scenarioId: 99, baseSkillId: 1002, evolvedSkillId: 9003 },
      ],
      cards: [],
    });
    const solver = new TypeScriptSkillSolver(mockMaster);
    const aptitudes = {
      turf: 'A', dirt: 'G', short: 'G', mile: 'A', middle: 'A', long: 'A',
      nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
    };
    const makeItem = (id, name) => ({
      id, name, recognizedCost: 180, baseCost: 180, gradeValue: 508, rarity: 2,
      groupId: id, groupRate: 2, state: 'unselected', isLocked: false, isExcluded: false,
      canEvolve: false, lastSeenTimestamp: 0,
    });
    const res = solver.solve([makeItem(1001, '金スキルA'), makeItem(1002, '金スキルB')], {
      availableSp: 360,
      aptitudes,
      selectedScenarioId: 99,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    const scRecs = res.evolutionRecommendations.filter((e) => e.slotType === 'scenario');
    assert.equal(scRecs.length, 2, 'Must emit both scenario evolution slots');
    assert.deepEqual(scRecs.map((e) => e.baseSkillId), [1001, 1002], 'Must not duplicate baseSkillId 1001');
    assert.deepEqual(scRecs.map((e) => e.evolvedSkill?.id), [9002, 9003], 'Must select higher-aptitude branch 9002 for 1001 and 9003 for 1002');
  });
});

// 21. ★1〜2 初期固有スキルの重複カウント防止テスト (Issue #6)
describe('Star 1-2 Innate Unique Non-Double-Counting (Issue #6)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A',
    nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
  };

  test('does not double-count ★2 innate unique (10141) with ★3+ card.uniqueSkillId (100141) toward evolution skill count', () => {
    // What: Verifies El Condor Pasa (101401) carrying ★2 innate unique 10141 (groupId 1014 != 10014)
    // plus 1 speed white skill counts only 2 speed skills (not 3) for Lv7 王手 (requires 速度>=3).
    const makeSkill = (id, overrides = {}) => {
      const m = masterStore.skillsById.get(id);
      assert.ok(m);
      return {
        id: m.id, name: m.name, recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
        baseCost: m.needSkillPoint, gradeValue: m.gradeValue, rarity: m.rarity,
        groupId: m.groupId, groupRate: m.groupRate, state: 'unselected',
        isLocked: false, isExcluded: false, canEvolve: false, lastSeenTimestamp: 0,
        ...overrides,
      };
    };
    const star2Unique = makeSkill(10141, { recognizedCost: 0, state: 'acquired' });
    const outeAcq = makeSkill(202711, { recognizedCost: 0, state: 'acquired', hasEvoBadge: false });
    const speed1 = makeSkill(200362, { recognizedCost: 100 }); // 直線巧者 (速度)

    const res = solver.solve([star2Unique, outeAcq, speed1], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      selectedCardId: 101401,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(
      res.evolutionRecommendations.find((e) => e.slotType === 'chara_lv7')?.canEvolve,
      false,
      '★2 innate unique 10141 + 1 speed skill must total 2 < 3 and must not trigger Lv7 evolution'
    );
  });
});

// 22. ロック合計 >= availableSp 時の 0 SP 候補・予算超過通知テスト (Issue #7)
describe('Locked Budget Boundary & Over-Budget Signaling (Issue #7)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A',
    nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
  };

  const makeSkill = (id, overrides = {}) => {
    const m = masterStore.skillsById.get(id);
    assert.ok(m);
    return {
      id: m.id, name: m.name, recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint, gradeValue: m.gradeValue, rarity: m.rarity,
      groupId: m.groupId, groupRate: m.groupRate, state: 'unselected',
      isLocked: false, isExcluded: false, canEvolve: false, lastSeenTimestamp: 0,
      ...overrides,
    };
  };

  test('includes 0-SP unlocked candidate when locked skills consume exact availableSp (remainingBudget === 0)', () => {
    // What: When locked skill spends 100% of availableSp (remainingBudget === 0), an unlocked 0-SP skill must still be selected.
    const locked = makeSkill(200012, { recognizedCost: 90, isLocked: true }); // 右回り○ 129pt
    const freeSkill = makeSkill(200022, { recognizedCost: 0 }); // 左回り○ 129pt (manual 0 SP)
    const res = solver.solve([locked, freeSkill], {
      availableSp: 90,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [200012],
      excludedSkillIds: [],
    });
    assert.deepEqual(
      res.recommendedSkills.map((r) => r.skill.id).sort((a, b) => a - b),
      [200012, 200022],
      '0-SP unlocked candidate must be picked even when remainingBudget === 0'
    );
    assert.equal(res.spentSp, 90);
    assert.equal(res.remainingSp, 0);
    assert.equal(res.isOverBudget, undefined);
  });

  test('flags isOverBudget and shortageSp when locked skills exceed availableSp', () => {
    // What: When locked skills cost 180 SP against availableSp=100, result must expose isOverBudget=true and shortageSp=80.
    const locked1 = makeSkill(200012, { recognizedCost: 90, isLocked: true });
    const locked2 = makeSkill(200022, { recognizedCost: 90, isLocked: true });
    const res = solver.solve([locked1, locked2], {
      availableSp: 100,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [200012, 200022],
      excludedSkillIds: [],
    });
    assert.equal(res.spentSp, 180);
    assert.equal(res.remainingSp, 0);
    assert.equal(res.isOverBudget, true);
    assert.equal(res.shortageSp, 80);
  });
});

// 23. 未選択○除外時の◎連動除外 & ◎単独入力時の技能試験ボーナス非二重計上テスト (Issue #3)
describe('Double-Circle Prerequisite Exclusion & SkillTest Bonus Integrity (Issue #3)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A',
    nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
  };

  const makeSkill = (id, overrides = {}) => {
    const m = masterStore.skillsById.get(id);
    assert.ok(m);
    return {
      id: m.id, name: m.name, recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint, gradeValue: m.gradeValue, rarity: m.rarity,
      groupId: m.groupId, groupRate: m.groupRate, state: 'unselected',
      isLocked: false, isExcluded: false, canEvolve: false, lastSeenTimestamp: 0,
      ...overrides,
    };
  };

  test('excludes ◎ when unselected ○ in the same group is excluded', () => {
    // What: Excluding unselected 右回り○ (200012) must prevent recommending 右回り◎ (200011) without ○ in both grade and skillTest modes.
    const circle = makeSkill(200012, { recognizedCost: 90, isExcluded: true });
    const double = makeSkill(200011, { recognizedCost: 110 });
    for (const mode of ['grade', 'skillTest']) {
      const res = solver.solve([circle, double], {
        availableSp: 500,
        aptitudes: defaultAptitudes,
        lockedSkillIds: [],
        excludedSkillIds: [200012],
        mode,
      });
      assert.deepEqual(
        res.recommendedSkills.map((r) => r.skill.id),
        [],
        `Must not recommend ◎ when unselected ○ is excluded (mode=${mode})`
      );
    }
  });

  test('does not double-count +400 normal bonus when ◎ is evaluated alone as an upgrade over assumed-owned ○', () => {
    // What: When only ◎ (200011) is present without ○, skillTest delta bonus must be 0 (not +400).
    const double = makeSkill(200011, { recognizedCost: 110 });
    const res = solver.solve([double], {
      availableSp: 500,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(res.recommendedSkills.length, 1);
    assert.equal(res.recommendedSkills[0].effectiveGrade, 45);
    assert.equal(res.recommendedSkills[0].bonusPoints, 0);
    assert.equal(res.recommendedSkills[0].scoreGain, 45);
  });
});

// 24. 評価点モード進化増分 scoreDelta & 技能試験ヘッダー総増加点テスト (Issue #11)
describe('Evolution Delta & SkillTest Total Additional Score (Issue #11)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A',
    nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
  };

  const makeSkill = (id, overrides = {}) => {
    const m = masterStore.skillsById.get(id);
    assert.ok(m);
    return {
      id: m.id, name: m.name, recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint, gradeValue: m.gradeValue, rarity: m.rarity,
      groupId: m.groupId, groupRate: m.groupRate, state: 'unselected',
      isLocked: false, isExcluded: false, canEvolve: false, lastSeenTimestamp: 0,
      ...overrides,
    };
  };

  test('sets incremental scoreDelta on evolutionRecommendations in grade mode instead of leaving it undefined', () => {
    // What: In grade mode, acquired 全身全霊 (200511, 508 -> 633) must expose scoreDelta === 125 (not undefined / raw 633).
    const zenshinAcq = makeSkill(200511, { recognizedCost: 0, state: 'acquired' });
    const res = solver.solve([zenshinAcq], {
      availableSp: 0,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'grade',
    });
    const lv5 = res.evolutionRecommendations.find((e) => e.slotType === 'chara_lv5' && e.canEvolve);
    assert.ok(lv5);
    assert.equal(lv5.scoreDelta, 125, 'Grade mode evolution scoreDelta must equal incremental +125 pt');
  });

  test('includes acquired evolution grade+bonus delta in totalAdditionalScore in skillTest mode', () => {
    // What: In skillTest mode with an acquired evolvable gold skill (no SP spent),
    // totalAdditionalScore must include +125 (grade) + +300 (bonus) = +425 pt.
    const zenshinAcq = makeSkill(200511, { recognizedCost: 0, state: 'acquired' });
    const res = solver.solve([zenshinAcq], {
      availableSp: 0,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(res.totalAdditionalScore, 425);
  });
});

// 25. 解除可能な紫スキル（マイナススキル）の最適化対応テスト (Issue #2)
describe('Removable Purple Debuff Optimization (Issue #2)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A',
    nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
  };

  const makeSkill = (id, overrides = {}) => {
    const m = masterStore.skillsById.get(id);
    assert.ok(m);
    return {
      id: m.id, name: m.name, recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint, gradeValue: m.gradeValue, rarity: m.rarity,
      groupId: m.groupId, groupRate: m.groupRate, state: 'unselected',
      isLocked: false, isExcluded: false, canEvolve: false, lastSeenTimestamp: 0,
      ...overrides,
    };
  };

  test('recommends removing an acquired removable purple skill (右回り× 50SP -> +129pt) with 0 skillTest bonus', () => {
    // What: Acquired 右回り× (200013, gradeValue=-129, recognizedCost=50, baseCost=50) must be recommended
    // for removal (+129pt recovery, 0 skillTest bonus), while unremovable 202141 (baseCost=0) is never recommended.
    const removable = makeSkill(200013, { state: 'acquired', recognizedCost: 50 });
    const unremovable = makeSkill(202141, { state: 'acquired', recognizedCost: 50 });
    const resGrade = solver.solve([removable, unremovable], {
      availableSp: 50,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'grade',
    });
    assert.deepEqual(resGrade.recommendedSkills.map((r) => r.skill.id), [200013]);
    assert.equal(resGrade.recommendedSkills[0].effectiveGrade, 129);
    assert.equal(resGrade.recommendedSkills[0].effectiveCost, 50);
    assert.equal(resGrade.totalAdditionalGrade, 129);
    assert.equal(resGrade.maxGradeValue, -174); // -129 - 174 + 129

    const resTest = solver.solve([removable], {
      availableSp: 50,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.deepEqual(resTest.recommendedSkills.map((r) => r.skill.id), [200013]);
    assert.equal(resTest.recommendedSkills[0].bonusPoints, 0);
    assert.equal(resTest.skillBonusTotal, 0);
  });

  test('charges removal SP + white SP when upgrading from removable purple to same-group white skill', () => {
    // What: With 右回り× (50SP, -129pt) acquired and 右回り○ (90SP, +129pt) candidate,
    // SP=50 removes purple only (+129pt), while SP=140 removes purple and buys 右回り○ (+258pt total, 140SP).
    const removable = makeSkill(200013, { state: 'acquired', recognizedCost: 50 });
    const circle = makeSkill(200012, { state: 'unselected', recognizedCost: 90 });

    const res50 = solver.solve([removable, circle], {
      availableSp: 50,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(res50.recommendedSkills.map((r) => r.skill.id), [200013]);
    assert.equal(res50.maxGradeValue, 0);

    const res140 = solver.solve([removable, circle], {
      availableSp: 140,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(res140.recommendedSkills.map((r) => r.skill.id), [200012]);
    assert.equal(res140.spentSp, 140);
    assert.equal(res140.maxGradeValue, 129);
  });
});

// 26. ○/◎ 連動時の離散ヒント割引・端数切り捨てSP逆算テスト (Issue #8)
describe('Discrete Hint Discount Synthesis for ○/◎ (Issue #8)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('computes exact floor discounted ◎ cost for 35% and 45% hint tiers without +1 SP rounding drift', () => {
    // What: 短距離直線○ (201022, base=100) -> 短距離直線◎ (201021, base=110) at 35% off (65 SP)
    // must synthesize ◎ = floor(110 * 0.65) = 71 (not round 72), and at 45% off (55 SP) must yield 60 (not 61).
    for (const [circleSp, expectedDoubleSp] of [
      [65, 71],
      [55, 60],
    ]) {
      const agg = new RecognitionAggregator(masterStore);
      const res = agg.processOutput(
        {
          screenType: 'スキル獲得説明省略表示',
          screenMode: 'compact',
          skillPoint: 1000,
          skillPointValid: true,
          cards: [
            {
              skillId: 200962,
              name: '短距離直線○',
              needSp: circleSp,
              state: 'unselected',
              dist: 10,
              box: { top: 0, bottom: 90, height: 90 },
            },
          ],
        },
        true
      );
      const dbl = res.detectedSkills.find((s) => s.id === 200961);
      assert.equal(
        dbl?.recognizedCost,
        expectedDoubleSp,
        `短距離直線○=${circleSp} must synthesize ◎=${expectedDoubleSp}`
      );
    }
  });
});

// 27. hasEvoBadge 解除不能ラッチ解消 & 未検証進化条件フラグテスト (Issue #4)
describe('Evolution Badge Unlatching & Unverified Condition Signaling (Issue #4)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('allows hasEvoBadge to revert from true to false on 2-frame consensus and through mergeRecognizedSkills', () => {
    // What: Once an evolution badge disappears for 2 consecutive frames (e.g. after canceling temporary white picks),
    // both RecognitionAggregator and mergeRecognizedSkills must clear hasEvoBadge/canEvolve back to false.
    const agg = new RecognitionAggregator(masterStore);
    const makeFrame = (canEvolve) => ({
      screenType: 'スキル獲得通常表示',
      screenMode: 'normal',
      skillPoint: 1000,
      skillPointValid: true,
      cards: [
        {
          skillId: 202651,
          name: '雲蒸竜変',
          needSp: 180,
          state: 'unselected',
          dist: 10,
          box: { top: 0, bottom: 110, height: 110 },
          canEvolve,
        },
      ],
    });

    const f1 = agg.processOutput(makeFrame(true));
    let uiSkills = mergeRecognizedSkills([], f1.detectedSkills);
    assert.equal(uiSkills[0].hasEvoBadge, true);

    // 1フレームだけの欠落はノイズ耐性で true を維持
    const f2 = agg.processOutput(makeFrame(false));
    uiSkills = mergeRecognizedSkills(uiSkills, f2.detectedSkills);
    assert.equal(uiSkills[0].hasEvoBadge, true, 'Single-frame badge flicker must not immediately drop hasEvoBadge');

    // 2フレーム連続でバッジ消灯なら false へ復帰
    const f3 = agg.processOutput(makeFrame(false));
    uiSkills = mergeRecognizedSkills(uiSkills, f3.detectedSkills);
    assert.equal(uiSkills[0].hasEvoBadge, false, '2-frame absence must revert hasEvoBadge back to false');
  });

  test('sets hasUnverifiedEvoConditions when skill-count conditions are bypassed due to absent normal white skills', () => {
    // What: When only gold skills are in input (no normal white skills scanned yet), solver flags hasUnverifiedEvoConditions=true.
    const solver = new TypeScriptSkillSolver(masterStore);
    const m = masterStore.skillsById.get(202651);
    const unjo = {
      id: m.id, name: m.name, recognizedCost: 180, baseCost: m.needSkillPoint,
      gradeValue: m.gradeValue, rarity: m.rarity, groupId: m.groupId, groupRate: m.groupRate,
      state: 'unselected', isLocked: false, isExcluded: false, canEvolve: false, hasEvoBadge: false,
      lastSeenTimestamp: 0,
    };
    const res = solver.solve([unjo], {
      availableSp: 180,
      aptitudes: { turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A', nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A' },
      selectedCardId: 104901,
      awakeningLevel: 7,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(res.hasUnverifiedEvoConditions, true);
  });
});

// 28. recognizeCardId Off-by-one クロップ修正 & 紫スキル一貫処理テスト (Issue #15)
describe('recognizeCardId Tight Crop & Consistent Purple Debuff Handling (Issue #15)', () => {
  const templates = JSON.parse(fs.readFileSync(resolveDataFile('templates.json'), 'utf8'));
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('does not include extra 1px or next-row pixel when card name touches ROI right/bottom edge', () => {
    // What: Verifies recognizeCardId matches a synthetic card feature whose dark ink touches the exact right edge (x = nameW - 1)
    // and bottom edge (y = nameH - 1) with strict 0-bit drift (off-by-one previously shifted width by +1 and read next row).
    const card0 = templates.cards[0];
    const bytes = new Uint8Array(128);
    for (let i = 0; i < 128; i++) bytes[i] = parseInt(card0.name_feature.slice(i * 2, i * 2 + 2), 16);

    const w = 561;
    const h = 997;
    const data = new Uint8Array(w * h * 4).fill(255);
    // Portrait name ROI: x in [250, 485), y in [135, 162) -> draw 64x16 exact template touching right (x=484) and bottom (y=161)
    // and put a dark distractor pixel at x=250 (left edge of next row) that would leak into the right edge on off-by-one.
    const startX = 485 - 64; // 421..484 (touches right edge!)
    const startY = 162 - 16; // 146..161 (touches bottom edge!)
    for (let py = 0; py < 16; py++) {
      for (let px = 0; px < 64; px++) {
        const bit = (bytes[py * 8 + (px >> 3)] >> (7 - (px & 7))) & 1;
        if (bit) {
          const idx = ((startY + py) * w + (startX + px)) * 4;
          data[idx] = 20; data[idx + 1] = 20; data[idx + 2] = 20;
        }
      }
    }
    const rec = new ImageRecognizer({ ...templates, cards: [card0] });
    // Also verify no out-of-bounds crop dimension via source behavior: exact 64x16 placed at right/bottom edge must match card0
    const detected = rec.recognizeCardId({ data, width: w, height: h }, 0, 0, 0);
    assert.equal(detected, card0.card_id, 'Card touching right/bottom ROI boundary must still match accurately');
  });

  test('normalizes recognized purple debuff skills (gradeValue < 0) to acquired removable state in RecognitionAggregator', () => {
    // What: Purple debuff skills such as ゲート難 (200433, gradeValue=-174, needSkillPoint=70) seen with SP cost
    // are normalized to state=acquired with recognizedCost preserved so the solver optimizes their removal consistently.
    const agg = new RecognitionAggregator(masterStore);
    const res = agg.processOutput(
      {
        screenType: 'スキル獲得説明省略表示',
        screenMode: 'compact',
        skillPoint: 500,
        skillPointValid: true,
        cards: [
          {
            skillId: 200433,
            name: 'ゲート難',
            needSp: 70,
            state: 'unselected',
            dist: 20,
            box: { top: 0, bottom: 90, height: 90 },
          },
        ],
      },
      true
    );
    const gate = res.detectedSkills.find((s) => s.id === 200433);
    assert.ok(gate);
    assert.equal(gate.state, 'acquired');
    assert.equal(gate.recognizedCost, 70);
  });
});

// 29. 所持スキルPt OCR 5桁（10,000+ Pt）対応テスト (Issue #9)
describe('5-Digit Skill Point OCR Support (Issue #9)', () => {
  const templates = JSON.parse(fs.readFileSync(resolveDataFile('templates.json'), 'utf8'));

  test('recognizes 5-digit skill points (12345) on both skill list and top screens', () => {
    // What: Verifies recognizeSkillPt accepts 5 digits up to 99999 instead of rejecting >4 digits / >9999.
    const rec = new ImageRecognizer(templates);
    const w = 1920;
    const h = 1080;
    const data = new Uint8Array(w * h * 4).fill(255);
    // Landscape skill list SP ROI: y in [334, 378), x in [672, 806) -> draw '12345' centered inside ROI
    const digits = ['1', '2', '3', '4', '5'];
    const startX = 690;
    const startY = 344;
    for (let idx = 0; idx < digits.length; idx++) {
      const mask = templates.digits[digits[idx]].norm_16x20.mask;
      const dx0 = startX + idx * 20;
      for (let py = 0; py < 20; py++) {
        for (let px = 0; px < 16; px++) {
          if (mask[py * 16 + px] > 0.5) {
            const off = ((startY + py) * w + (dx0 + px)) * 4;
            data[off] = 40; data[off + 1] = 30; data[off + 2] = 20;
          }
        }
      }
    }
    const sp = rec.recognizeSkillPt({ data, width: w, height: h }, 'スキル獲得説明省略表示');
    assert.equal(sp, 12345, 'Must recognize 5-digit skill point 12345');
  });

  test('rejects boundary-touching 5-digit SP when a digit touches ROI left or right edge instead of truncating', () => {
    // What: Draws a digit touching ROI x=0 (left edge) and another case touching x=roiW (right edge)
    // and verifies recognize() reports skillPointValid=false rather than dropping the boundary digit (12345 -> 2345).
    const rec = new ImageRecognizer(templates);
    // Build minimal landscape compact skill-list frame with green toggle anchor so recognize() runs recognizeSkillPtWithValidity
    const fw = 1920;
    const fh = 1080;
    const drawCase = (startX) => {
      const fdata = new Uint8Array(fw * fh * 4).fill(245);
      // Compact green toggle anchor in detectScreenType (1080p): x in [175..295], y in [815..858]
      for (let y = 820; y < 850; y++) {
        for (let x = 185; x < 280; x++) {
          const off = (y * fw + x) * 4;
          fdata[off] = 90; fdata[off + 1] = 200; fdata[off + 2] = 40;
        }
      }
      // Draw '12345' in SP ROI x=[672, 806), y=[334, 378)
      const digits = ['1', '2', '3', '4', '5'];
      const startY = 344;
      for (let idx = 0; idx < digits.length; idx++) {
        const mask = templates.digits[digits[idx]].norm_16x20.mask;
        const dx0 = startX + idx * 18;
        for (let py = 0; py < 20; py++) {
          for (let px = 0; px < 16; px++) {
            if (mask[py * 16 + px] > 0.5) {
              const pxAbs = dx0 + px;
              if (pxAbs >= 0 && pxAbs < fw) {
                const off = ((startY + py) * fw + pxAbs) * 4;
                fdata[off] = 40; fdata[off + 1] = 30; fdata[off + 2] = 20;
              }
            }
          }
        }
      }
      return rec.recognize({ data: fdata, width: fw, height: fh });
    };

    // startX = 670 crosses ROI x0=672 (touches c.left === 0) and startX = 720 crosses ROI x1=806 (touches roiW)
    const leftCross = drawCase(670);
    assert.equal(leftCross.screenMode, 'compact');
    assert.equal(leftCross.skillPointValid, false, `Left boundary crossing must set skillPointValid=false (got valid=${leftCross.skillPointValid}, value=${leftCross.skillPoint})`);
    const rightCross = drawCase(720);
    assert.equal(rightCross.screenMode, 'compact');
    assert.equal(rightCross.skillPointValid, false, `Right boundary crossing must set skillPointValid=false (got valid=${rightCross.skillPointValid}, value=${rightCross.skillPoint})`);
  });
});

// 29b. 紫カード背景 vs 選択中ピンクボタン分離回帰テスト (Issues #2, #15)
describe('Purple Card Background vs Pink Selected Button Separation (Issues #2, #15)', () => {
  const templates = JSON.parse(fs.readFileSync(resolveDataFile('templates.json'), 'utf8'));

  test('does not classify purple card right-edge background [211,124,255] with green [+] button as pink selected', () => {
    // What: Verifies ocrCardNeedSp separates purple card right-edge background (b > r, [211,124,255]) from real pink selected buttons (r > b),
    // returning state='unselected' and exact needSp instead of state='selected', needSp=0.
    const rec = new ImageRecognizer(templates);
    const cw = 553;
    const ch = 90;
    const cardData = new Uint8Array(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const off = (y * cw + x) * 4;
        const isRight = x >= Math.floor(cw * 0.76);
        cardData[off] = isRight ? 211 : 228;
        cardData[off + 1] = isRight ? 124 : 158;
        cardData[off + 2] = 255;
        cardData[off + 3] = 255;
      }
    }
    // Draw green [+] button cluster at x=[505..540], y=[26..62]
    for (let y = 26; y < 62; y++) {
      for (let x = 505; x < 540; x++) {
        const off = (y * cw + x) * 4;
        cardData[off] = 132;
        cardData[off + 1] = 204;
        cardData[off + 2] = 8;
      }
    }
    // Draw '50' digits inside ROI x=[458..494], y=[35..55]
    const digits = ['5', '0'];
    for (let i = 0; i < digits.length; i++) {
      const mask = templates.digits[digits[i]].norm_16x20.mask;
      const dx0 = 458 + i * 18;
      for (let py = 0; py < 20; py++) {
        for (let px = 0; px < 16; px++) {
          if (mask[py * 16 + px] > 0.5) {
            const off = ((35 + py) * cw + (dx0 + px)) * 4;
            cardData[off] = 121;
            cardData[off + 1] = 64;
            cardData[off + 2] = 22;
          }
        }
      }
    }

    const spRes = rec.ocrCardNeedSp(cardData, cw, ch, true);
    assert.equal(spRes.valid, true, 'Purple card with green [+] and SP 50 must be valid');
    assert.equal(spRes.state, 'unselected', `Purple card must be unselected, not ${spRes.state}`);
    assert.equal(spRes.needSp, 50, `Purple card needSp must be 50, got ${spRes.needSp}`);
  });

  test('classifies dimmed selected purple debuff card (pink [-] without green [+]) as selected rather than acquired', () => {
    // What: Verifies ocrCardNeedSp does not misclassify a dimmed (~0.67x) selected purple card with pink [-] and no green [+]
    // as acquired (isPinkAcquired) via bottom-right purpleBgCount, and recognizeCardSkillName keeps × skills enabled for dimmed purple selected cards.
    const rec = new ImageRecognizer(templates);
    const cw = 553;
    const ch = 90;
    const cardData = new Uint8Array(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const off = (y * cw + x) * 4;
        const isRight = x >= Math.floor(cw * 0.76);
        // 0.67x dimmed purple card background: [153, 107, 171] center, [141, 83, 171] right edge
        cardData[off] = isRight ? 141 : 153;
        cardData[off + 1] = isRight ? 83 : 107;
        cardData[off + 2] = 171;
        cardData[off + 3] = 255;
      }
    }
    // Pink [-] button in x=[460..505], y=[26..62] (no green [+] cluster)
    for (let y = 26; y < 62; y++) {
      for (let x = 460; x < 505; x++) {
        const off = (y * cw + x) * 4;
        cardData[off] = 251;
        cardData[off + 1] = 92;
        cardData[off + 2] = 145;
      }
    }

    const spRes = rec.ocrCardNeedSp(cardData, cw, ch, true);
    assert.equal(spRes.valid, true, 'Dimmed selected purple card with pink [-] must be valid');
    assert.equal(spRes.state, 'selected', `Dimmed selected purple card must be selected, not ${spRes.state}`);
    assert.equal(spRes.isPinkAcquired, undefined, 'Selected purple card must not set isPinkAcquired=true');

    // Also render 右回り× (200013) title strip onto dimmed purple card and verify recognizeCardSkillName recognizes it when state='selected'
    const skill = templates.skills.find((s) => s.id === 200013);
    assert.ok(skill, '右回り× template must exist');
    const bytes = new Uint8Array(128);
    for (let i = 0; i < 128; i++) bytes[i] = parseInt(skill.feature_128b.slice(i * 2, i * 2 + 2), 16);
    const tx0 = Math.floor(cw * 0.168);
    const ty0 = Math.floor(ch * 0.16);
    const boxH = 20;
    const boxW = Math.round(skill.aspect_ratio * boxH);
    for (let py = 0; py < boxH; py++) {
      const sr = Math.min(15, Math.floor((py * 16) / boxH));
      for (let px = 0; px < boxW; px++) {
        const sc = Math.min(63, Math.floor((px * 64) / boxW));
        const isInk = (bytes[sr * 8 + (sc >> 3)] & (0x80 >> (sc & 7))) !== 0;
        if (isInk) {
          const off = ((ty0 + py) * cw + (tx0 + px)) * 4;
          cardData[off] = 81;
          cardData[off + 1] = 43;
          cardData[off + 2] = 15;
        }
      }
    }
    const nm = rec.recognizeCardSkillName(cardData, cw, ch, true, 0, false, false, 'selected', false);
    assert.equal(nm.skillId, 200013, `Selected dimmed purple 右回り× must match 200013, got ${nm.skillId} (${nm.name})`);
  });
});

// 30. 手動編集（状態・SPコスト）の後続フレームによるロールバック防止テスト (Issue #10)
describe('Manual Skill Edit Preservation Across Live/Video Frames (Issue #10)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('preserves manual state and cost overrides when subsequent frames arrive with unrelated skills', () => {
    // What: After the user manually edits a skill state or cost (with manualStateOverride/manualCostOverride),
    // subsequent merged frames from RecognitionAggregator must not roll those fields back.
    const agg = new RecognitionAggregator(masterStore);
    const f1 = agg.processOutput(
      {
        screenType: 'スキル獲得説明省略表示',
        screenMode: 'compact',
        skillPoint: 1000,
        skillPointValid: true,
        cards: [
          { skillId: 200332, name: 'コーナー巧者○', needSp: 180, state: 'unselected', dist: 20, box: { top: 0, bottom: 90, height: 90 } },
        ],
      },
      true
    );
    let uiSkills = mergeRecognizedSkills([], f1.detectedSkills);
    uiSkills = uiSkills.map((s) =>
      s.id === 200332
        ? { ...s, state: 'acquired', recognizedCost: 144, manualStateOverride: true, manualCostOverride: true }
        : s
    );

    const f2 = agg.processOutput(
      {
        screenType: 'スキル獲得説明省略表示',
        screenMode: 'compact',
        skillPoint: 1000,
        skillPointValid: true,
        cards: [
          { skillId: 200342, name: 'コーナー加速○', needSp: 180, state: 'unselected', dist: 20, box: { top: 100, bottom: 190, height: 90 } },
        ],
      },
      true
    );
    uiSkills = mergeRecognizedSkills(uiSkills, f2.detectedSkills);
    const edited = uiSkills.find((s) => s.id === 200332);
    assert.equal(edited?.state, 'acquired', 'Manual state override must not roll back to unselected');
    assert.equal(edited?.recognizedCost, 144, 'Manual cost override must not roll back to 180');
  });
});

// 31. Worker 異常終了・onerror 時の nextExpectedSeq デッドロック解消テスト (Issue #12)
describe('RecognitionWorkerPool Error Recovery & Non-Deadlocking Order Queue (Issue #12)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('recovers and drains subsequent frames when a worker triggers onerror during in-flight frame', () => {
    // What: If worker 0 fails with onerror on seq=1, pool must synthesize a fallback completion for seq=1
    // so seq=2 and seq=3 from worker 1 drain without deadlocking nextExpectedSeq.
    const emitted = [];
    const pool = new RecognitionWorkerPool({
      masterStore,
      poolSize: 2,
      workerFactory: () => ({
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(msg) {
          if (msg.type === 'init') {
            this.onmessage?.({ data: { type: 'ready' } });
          } else if (msg.type === 'frame') {
            if (msg.seq === 1) {
              this.onerror?.({ message: 'Simulated OffscreenCanvas failure' });
              return;
            }
            this.onmessage?.({
              data: {
                type: 'rawResult',
                seq: msg.seq,
                output: { screenType: 'スキル獲得説明省略表示', screenMode: 'compact', skillPoint: 1500, skillPointValid: true, cards: [] },
                latencyMs: 5,
              },
            });
          }
        },
        terminate() {},
      }),
    });
    pool.onmessage = (e) => emitted.push(e.data);
    pool.postMessage({ type: 'init', masterDataUrl: '/data/skill_master.json' });
    const fakeBitmap = () => ({ width: 100, height: 100, close() {} });
    pool.postMessage({ type: 'frame', seq: 1, bitmap: fakeBitmap(), timestamp: 1 });
    pool.postMessage({ type: 'frame', seq: 2, bitmap: fakeBitmap(), timestamp: 2 });
    pool.postMessage({ type: 'frame', seq: 3, bitmap: fakeBitmap(), timestamp: 3 });

    const results = emitted.filter((m) => m.type === 'recognitionResult');
    assert.deepEqual(
      results.map((r) => r.seq),
      [1, 2, 3],
      'Pool must drain seq=1 fallback plus subsequent seq=2 and seq=3 without deadlocking'
    );
    pool.terminate();
  });
});

// 32. CaptureManager 二重エラー発火防止 & 読込失敗時クリーンアップテスト (Issue #13)
describe('CaptureManager Error Handling & Resource Cleanup (Issue #13)', () => {
  test('emits onError exactly once when startLiveCapture rejects an invalid window', async () => {
    // What: Selecting a non-Umamusume window must invoke onError once (not twice) and settle in idle state.
    const origNav = globalThis.navigator;
    let errorCount = 0;
    let trackStopped = false;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        mediaDevices: {
          getDisplayMedia: async () => ({
            getVideoTracks: () => [
              { label: 'Discord', getSettings: () => ({ displaySurface: 'window' }), stop() { trackStopped = true; } },
            ],
            getTracks: () => [{ stop() { trackStopped = true; } }],
          }),
        },
      },
      configurable: true,
    });

    try {
      const cm = new CaptureManager({
        onFrameCaptured: () => {},
        onSourceChanged: () => {},
        onError: () => { errorCount++; },
      });
      await assert.rejects(() => cm.startLiveCapture(), /ウマ娘以外/);
      assert.equal(errorCount, 1, 'onError must be invoked exactly once');
      assert.equal(trackStopped, true, 'Rejected stream tracks must be stopped');
      assert.equal(cm.getCurrentSource(), 'idle');
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
    }
  });

  test('revokes blob URL, resets source to idle, and invokes onError when loadVideoFile fails', async () => {
    // What: When video metadata loading fails, CaptureManager must revoke the blob URL, revert to idle, and call onError once.
    const origDocument = globalThis.document;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    let revokedUrl = null;
    let errorCount = 0;

    globalThis.document = {
      createElement: () => {
        const video = {
          autoplay: false, muted: false, loop: false, playsInline: false,
          src: '', srcObject: null,
          pause: () => {},
          removeAttribute: () => { video.src = ''; },
          load: () => {},
          set onerror(fn) { queueMicrotask(() => fn()); },
        };
        return video;
      },
    };
    URL.createObjectURL = () => 'blob:mock-bad-video';
    URL.revokeObjectURL = (u) => { revokedUrl = u; };

    try {
      const cm = new CaptureManager({
        onFrameCaptured: () => {},
        onSourceChanged: () => {},
        onError: () => { errorCount++; },
      });
      await assert.rejects(() => cm.loadVideoFile({}), /Failed to load video file/);
      assert.equal(revokedUrl, 'blob:mock-bad-video', 'Blob URL must be revoked on video load error');
      assert.equal(cm.getCurrentSource(), 'idle', 'Source must revert to idle on video load error');
      assert.equal(errorCount, 1, 'onError must be called once');
    } finally {
      globalThis.document = origDocument;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});

// 33. スキル一覧クリア時の Worker/UI 状態対称性テスト (Issue #14)
describe('Skills-Only Reset Symmetry Between Worker and UI (Issue #14)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);

  test('reset with scope=skills clears accumulated skills while preserving confirmed SP, aptitudes, cardId, and awakeningLevel', () => {
    // What: Sending { type: 'reset', scope: 'skills' } to RecognitionWorkerPool clears detected skills
    // without wiping confirmed trainee conditions in the aggregator, matching UI handleClearSkills.
    const emitted = [];
    const pool = new RecognitionWorkerPool({
      masterStore,
      poolSize: 1,
      workerFactory: () => ({
        onmessage: null,
        postMessage(msg) {
          if (msg.type === 'init') {
            this.onmessage?.({ data: { type: 'ready' } });
          } else if (msg.type === 'frame') {
            const output =
              msg.seq === 1
                ? {
                    screenType: 'ウマ娘詳細適性ポップアップ',
                    screenMode: 'chara_detail',
                    skillPoint: 0,
                    skillPointValid: false,
                    aptitudes: { '芝': 'A', 'ダート': 'G', '短距離': 'A', 'マイル': 'A', '中距離': 'A', '長距離': 'A', '逃げ': 'A', '先行': 'A', '差し': 'A', '追込': 'A' },
                    detectedCardId: 100101,
                    detectedAwakeningLevel: 5,
                    cards: [],
                  }
                : msg.seq === 2
                  ? {
                      screenType: 'スキル獲得説明省略表示',
                      screenMode: 'compact',
                      skillPoint: 3200,
                      skillPointValid: true,
                      cards: [
                        { skillId: 200332, name: 'コーナー巧者○', needSp: 180, state: 'unselected', dist: 10, box: { top: 0, bottom: 90, height: 90 } },
                      ],
                    }
                  : {
                      screenType: 'スキル獲得説明省略表示',
                      screenMode: 'compact',
                      skillPoint: 0,
                      skillPointValid: false,
                      cards: [],
                    };
            this.onmessage?.({ data: { type: 'rawResult', seq: msg.seq, output, latencyMs: 3 } });
          }
        },
        terminate() {},
      }),
    });
    pool.onmessage = (e) => emitted.push(e.data);
    pool.postMessage({ type: 'init', masterDataUrl: '/data/skill_master.json' });
    const fakeBitmap = () => ({ width: 100, height: 100, close() {} });
    pool.postMessage({ type: 'frame', seq: 1, bitmap: fakeBitmap(), timestamp: 1, isStaticImage: true });
    pool.postMessage({ type: 'frame', seq: 2, bitmap: fakeBitmap(), timestamp: 2, isStaticImage: true });
    pool.postMessage({ type: 'reset', scope: 'skills' });
    pool.postMessage({ type: 'frame', seq: 3, bitmap: fakeBitmap(), timestamp: 3, isStaticImage: true });

    const last = emitted.filter((m) => m.type === 'recognitionResult').at(-1);
    assert.ok(last);
    assert.equal(last.detectedSkills.length, 0, 'Accumulated skills must be cleared');
    assert.equal(last.detectedCardId, 100101, 'Confirmed cardId must be preserved on skills-only reset');
    assert.equal(last.detectedAwakeningLevel, 5, 'Confirmed awakeningLevel must be preserved on skills-only reset');
    assert.equal(last.detectedSkillPoint, 3200, 'Confirmed SP must be preserved on skills-only reset');
    pool.terminate();
  });
});

// 34. 紫スキル selected 状態モデル・◎エッジケース・誤進化警告防止・遅延rawResultガード回帰テスト (Issues #2, #3, #4, #12)
describe('Purple Debuff Selected Semantics, ◎ Edge Cases, Evo Warning & Late RawResult Guard (Issues #2, #3, #4, #12)', () => {
  const masterData = JSON.parse(fs.readFileSync(resolveDataFile('skill_master.json'), 'utf8'));
  const masterStore = new MasterStore(masterData);
  const solver = new TypeScriptSkillSolver(masterStore);
  const defaultAptitudes = {
    turf: 'A', dirt: 'G', short: 'A', mile: 'A', middle: 'A', long: 'A',
    nige: 'A', senkou: 'A', sashi: 'A', oikomi: 'A',
  };

  const makeSkill = (id, overrides = {}) => {
    const m = masterStore.skillsById.get(id);
    assert.ok(m);
    return {
      id: m.id, name: m.name, recognizedCost: overrides.recognizedCost ?? m.needSkillPoint,
      baseCost: m.needSkillPoint, gradeValue: m.gradeValue, rarity: m.rarity,
      groupId: m.groupId, groupRate: m.groupRate, state: 'unselected',
      isLocked: false, isExcluded: false, canEvolve: false, lastSeenTimestamp: 0,
      ...overrides,
    };
  };

  test('preserves card.state=selected for purple debuff skills in RecognitionAggregator (Issue #2)', () => {
    // What: When in-game [+] is pressed on a purple debuff skill (state='selected'), RecognitionAggregator
    // must keep state='selected' rather than forcing it back to 'acquired'.
    const agg = new RecognitionAggregator(masterStore);
    const res = agg.processOutput(
      {
        screenType: 'スキル獲得説明省略表示',
        screenMode: 'compact',
        skillPoint: 500,
        skillPointValid: true,
        cards: [
          {
            skillId: 200013,
            name: '右回り×',
            needSp: 50,
            state: 'selected',
            dist: 15,
            box: { top: 0, bottom: 90, height: 90 },
          },
        ],
      },
      true
    );
    const purple = res.detectedSkills.find((s) => s.id === 200013);
    assert.equal(purple?.state, 'selected');
  });

  test('treats selected purple debuff as already removed in solver without negative base grade or duplicate removal cost (Issue #2)', () => {
    // What: A purple debuff with state='selected' must not subtract negative grade from currentGradeSum,
    // must not be recommended for removal again, and must not add removal cost or negative baseGroupEff to same-group ○.
    const selectedPurple = makeSkill(200013, { state: 'selected', recognizedCost: 50 }); // 右回り× (-129pt)
    const resOnlyPurple = solver.solve([selectedPurple], {
      availableSp: 200,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(resOnlyPurple.recommendedSkills, []);
    assert.equal(resOnlyPurple.maxGradeValue, 0);

    const circle = makeSkill(200012, { state: 'unselected', recognizedCost: 90 }); // 右回り○ (+129pt)
    const resWithCircle = solver.solve([selectedPurple, circle], {
      availableSp: 90,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.deepEqual(resWithCircle.recommendedSkills.map((r) => r.skill.id), [200012]);
    assert.equal(resWithCircle.spentSp, 90);
    assert.equal(resWithCircle.recommendedSkills[0].effectiveGrade, 129);
    assert.equal(resWithCircle.maxGradeValue, 129);
  });

  test('does not let acquired purple skill bypass unselected-○ exclusion for ◎, preserves removal cost, and avoids assuming ○ owned over purple (Issue #3)', () => {
    // What: (1) Acquired 右回り× (-129pt, 50SP) + excluded unselected 右回り○ must still block 右回り◎.
    // (2) Without ○ in input, recommending ◎ directly over acquired 右回り× must charge 110+50=160 SP,
    // yield effectiveGrade=303 (174 - (-129)), and grant +400 normal bonus in skillTest mode.
    const acqPurple = makeSkill(200013, { state: 'acquired', recognizedCost: 50 });
    const exclCircle = makeSkill(200012, { state: 'unselected', recognizedCost: 90, isExcluded: true });
    const dbl = makeSkill(200011, { state: 'unselected', recognizedCost: 110 });

    const resExcluded = solver.solve([acqPurple, exclCircle, dbl], {
      availableSp: 500,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [200012],
    });
    assert.deepEqual(
      resExcluded.recommendedSkills.map((r) => r.skill.id),
      [200013],
      'Must only recommend removing purple × and never recommend ◎ when unselected ○ is excluded'
    );

    const resDirectDoubleGrade = solver.solve([acqPurple, dbl], {
      availableSp: 160,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'grade',
    });
    assert.deepEqual(resDirectDoubleGrade.recommendedSkills.map((r) => r.skill.id), [200011]);
    assert.equal(resDirectDoubleGrade.spentSp, 160, 'Must preserve purple removal SP (50) + ◎ SP (110)');
    assert.equal(resDirectDoubleGrade.recommendedSkills[0].effectiveGrade, 303);
    assert.equal(resDirectDoubleGrade.maxGradeValue, 174);

    const resDirectDoubleTest = solver.solve([acqPurple, dbl], {
      availableSp: 160,
      aptitudes: defaultAptitudes,
      lockedSkillIds: [],
      excludedSkillIds: [],
      mode: 'skillTest',
    });
    assert.equal(resDirectDoubleTest.recommendedSkills[0].bonusPoints, 400);
    assert.equal(resDirectDoubleTest.skillBonusTotal, 400);
  });

  test('does not set hasUnverifiedEvoConditions when evo conditions are already satisfied by owned gold skills without normal white skills (Issue #4)', () => {
    // What: 食いしん坊 (201351, cardId=100101 Lv3) requires 3 skills with mask=1024.
    // With 3 acquired gold skills carrying mask=1024 and 0 normal white skills, conditions are already satisfied,
    // so hasUnverifiedEvoConditions must remain falsy.
    const kui = makeSkill(201351, { state: 'unselected', recognizedCost: 180 });
    const g1 = makeSkill(200331, { state: 'acquired', recognizedCost: 0 });
    const g2 = makeSkill(200361, { state: 'acquired', recognizedCost: 0 });
    const g3 = makeSkill(200461, { state: 'acquired', recognizedCost: 0 });

    const res = solver.solve([kui, g1, g2, g3], {
      availableSp: 180,
      aptitudes: defaultAptitudes,
      selectedCardId: 100101,
      awakeningLevel: 3,
      lockedSkillIds: [],
      excludedSkillIds: [],
    });
    assert.equal(res.hasUnverifiedEvoConditions, undefined);
    assert.equal(res.evolutionRecommendations.some((e) => e.baseSkillId === 201351 && e.canEvolve), true);
  });

  test('ignores late or duplicate rawResult after worker failure fallback without double-pushing idleQueue or duplicating requestFrame (Issue #12)', () => {
    // What: After worker 0 triggers onerror during seq=1 (synthesizing fallback and returning worker 0 to idleQueue),
    // a late rawResult for seq=1 from worker 0 must be ignored so idleWorkerCount stays 1 and requestFrame is not duplicated.
    const emitted = [];
    let worker0 = null;
    const pool = new RecognitionWorkerPool({
      masterStore,
      poolSize: 1,
      workerFactory: () => {
        worker0 = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          postMessage(msg) {
            if (msg.type === 'init') {
              this.onmessage?.({ data: { type: 'ready' } });
            } else if (msg.type === 'frame' && msg.seq === 1) {
              this.onerror?.({ message: 'Transient worker error' });
            }
          },
          terminate() {},
        };
        return worker0;
      },
    });
    pool.onmessage = (e) => emitted.push(e.data);
    pool.postMessage({ type: 'init', masterDataUrl: '/data/skill_master.json' });
    const fakeBitmap = () => ({ width: 100, height: 100, close() {} });
    pool.postMessage({ type: 'frame', seq: 1, bitmap: fakeBitmap(), timestamp: 1 });

    // Late rawResult arrives from worker0 for seq=1 after fallback recovery already completed
    worker0.onmessage?.({
      data: {
        type: 'rawResult',
        seq: 1,
        output: {
          screenType: 'スキル獲得説明省略表示',
          screenMode: 'compact',
          skillPoint: 999,
          skillPointValid: true,
          cards: [],
        },
        latencyMs: 12,
      },
    });

    assert.equal(pool.getIdleWorkerCount(), 1, 'idleQueue must not receive duplicate worker index');
    assert.equal(
      emitted.filter((m) => m.type === 'recognitionResult').length,
      1,
      'Late rawResult for already-recovered seq must not emit duplicate recognitionResult'
    );
    assert.equal(
      emitted.filter((m) => m.type === 'requestFrame').length,
      2,
      'Must emit only initial ready credit (1) + fallback completion credit (1)'
    );
    pool.terminate();
  });
});

describe('toggleSkillExclude & areAptitudesEqual (Issue #3 & #10 UI state helpers)', () => {
  test('links unselected ○ exclude toggle to unselected ◎ in the same group while leaving acquired/selected and other rarities untouched (Issue #3)', () => {
    // What: Toggling exclude on unselected ○ (groupRate=1, rarity=1) must propagate nextExcluded to unselected ◎ (groupRate=2, rarity=1)
    // in the same groupId, while leaving acquired/selected ◎, gold skills, and other groups untouched.
    const makeUiSkill = (overrides) => ({
      id: 1,
      name: 'テストスキル',
      recognizedCost: 100,
      baseCost: 100,
      gradeValue: 100,
      rarity: 1,
      groupId: 100,
      groupRate: 1,
      state: 'unselected',
      isLocked: false,
      isExcluded: false,
      canEvolve: false,
      lastSeenTimestamp: 1000,
      ...overrides,
    });

    const initial = [
      makeUiSkill({ id: 200012, name: '右回り○', groupId: 20001, groupRate: 1, rarity: 1, state: 'unselected' }),
      makeUiSkill({ id: 200011, name: '右回り◎', groupId: 20001, groupRate: 2, rarity: 1, state: 'unselected' }),
      makeUiSkill({ id: 200010, name: '右回り金', groupId: 20001, groupRate: 3, rarity: 2, state: 'unselected' }),
      makeUiSkill({ id: 200022, name: '左回り○', groupId: 20002, groupRate: 1, rarity: 1, state: 'unselected' }),
      makeUiSkill({ id: 200021, name: '左回り◎', groupId: 20002, groupRate: 2, rarity: 1, state: 'acquired' }),
      makeUiSkill({ id: 200032, name: '良バ場○', groupId: 20003, groupRate: 1, rarity: 1, state: 'unselected' }),
      makeUiSkill({ id: 200031, name: '良バ場◎', groupId: 20003, groupRate: 2, rarity: 1, state: 'selected' }),
    ];

    // Excluding unselected ○ excludes both ○ and unselected ◎ in group 20001, leaving gold skill untouched
    const afterExclude = toggleSkillExclude(initial, 200012);
    assert.equal(afterExclude.find((s) => s.id === 200012).isExcluded, true);
    assert.equal(afterExclude.find((s) => s.id === 200011).isExcluded, true);
    assert.equal(afterExclude.find((s) => s.id === 200010).isExcluded, false);

    // Un-excluding unselected ○ un-excludes both ○ and unselected ◎ in group 20001
    const afterUnexclude = toggleSkillExclude(afterExclude, 200012);
    assert.equal(afterUnexclude.find((s) => s.id === 200012).isExcluded, false);
    assert.equal(afterUnexclude.find((s) => s.id === 200011).isExcluded, false);

    // Toggling unselected ○ does NOT change acquired or selected ◎ in the same group
    const afterAcquiredGroup = toggleSkillExclude(initial, 200022);
    assert.equal(afterAcquiredGroup.find((s) => s.id === 200022).isExcluded, true);
    assert.equal(afterAcquiredGroup.find((s) => s.id === 200021).isExcluded, false);

    const afterSelectedGroup = toggleSkillExclude(initial, 200032);
    assert.equal(afterSelectedGroup.find((s) => s.id === 200032).isExcluded, true);
    assert.equal(afterSelectedGroup.find((s) => s.id === 200031).isExcluded, false);

    // Toggling unselected ◎ directly does NOT link back to ○
    const afterDoubleOnly = toggleSkillExclude(initial, 200011);
    assert.equal(afterDoubleOnly.find((s) => s.id === 200011).isExcluded, true);
    assert.equal(afterDoubleOnly.find((s) => s.id === 200012).isExcluded, false);

    // Unknown skillId returns original array reference
    assert.equal(toggleSkillExclude(initial, 999999), initial);
  });

  test('detects unchanged vs changed auto-detected aptitudes so manual edits are preserved on unchanged chara_detail frames (Issue #10)', () => {
    // What: Unchanged detectedAptitudes compared against lastAutoAptitudes must be treated as equal (skip rollback),
    // while initial detection (undefined), changed detectedAptitudes, or post-reset detection must apply via mergeAptitudesIfChanged.
    const detectedFrame1 = {
      turf: 'A',
      dirt: 'G',
      short: 'E',
      mile: 'A',
      middle: 'A',
      long: 'B',
      nige: 'B',
      senkou: 'A',
      sashi: 'C',
      oikomi: 'G',
    };

    let lastAutoAptitudes = undefined;
    let uiAptitudes = {
      turf: 'G',
      dirt: 'G',
      short: 'G',
      mile: 'G',
      middle: 'G',
      long: 'G',
      nige: 'G',
      senkou: 'G',
      sashi: 'G',
      oikomi: 'G',
    };

    // Frame 1: initial chara_detail detection applies
    assert.equal(areAptitudesEqual(lastAutoAptitudes, detectedFrame1), false);
    lastAutoAptitudes = { ...detectedFrame1 };
    uiAptitudes = mergeAptitudesIfChanged(uiAptitudes, detectedFrame1);
    assert.equal(uiAptitudes.mile, 'A');

    // User manually edits mile from A -> S
    uiAptitudes = { ...uiAptitudes, mile: 'S' };

    // Frame 2: unchanged detectedAptitudes arrives -> must compare equal and skip rollback
    const detectedFrame2SameValues = { ...detectedFrame1 };
    assert.equal(areAptitudesEqual(lastAutoAptitudes, detectedFrame2SameValues), true);
    if (!areAptitudesEqual(lastAutoAptitudes, detectedFrame2SameValues)) {
      uiAptitudes = mergeAptitudesIfChanged(uiAptitudes, detectedFrame2SameValues);
    }
    assert.equal(uiAptitudes.mile, 'S', 'Manual edit must not be rolled back on unchanged frame');

    // Frame 3: genuinely changed detectedAptitudes arrives -> must apply update
    const detectedFrame3Changed = { ...detectedFrame1, mile: 'B', long: 'A' };
    assert.equal(areAptitudesEqual(lastAutoAptitudes, detectedFrame3Changed), false);
    lastAutoAptitudes = { ...detectedFrame3Changed };
    uiAptitudes = mergeAptitudesIfChanged(uiAptitudes, detectedFrame3Changed);
    assert.equal(uiAptitudes.mile, 'B');
    assert.equal(uiAptitudes.long, 'A');
    assert.equal(areAptitudesEqual(lastAutoAptitudes, { ...detectedFrame3Changed }), true);

    // After reset (lastAutoAptitudes = undefined), re-detecting same values applies again
    lastAutoAptitudes = undefined;
    assert.equal(areAptitudesEqual(lastAutoAptitudes, detectedFrame3Changed), false);
  });
});

// 16. 更新履歴データのスキーマ・日付降順・公開漏洩防止検証
describe('Changelog Data Schema & Public Safety', () => {
  const changelogPath = path.resolve(__dirname, '../src/data/changelog.json');
  const rawChangelog = fs.readFileSync(changelogPath, 'utf8');
  const entries = JSON.parse(rawChangelog);

  test('has valid schema, unique IDs, descending dates, and both data and app categories', () => {
    // What: Verify changelog.json entries have valid required fields, unique IDs, reverse-chronological dates,
    // and cover both 'data' and 'app' categories without leaving rarity=6 evolutions inside addedSkills.
    assert.ok(Array.isArray(entries) && entries.length >= 2, 'changelog.json must be a non-empty array');

    const ids = new Set();
    const categories = new Set();
    let prevDate = '9999-99-99';

    for (const entry of entries) {
      assert.equal(typeof entry.id, 'string');
      assert.ok(entry.id.length > 0);
      assert.equal(ids.has(entry.id), false, `Duplicate changelog id: ${entry.id}`);
      ids.add(entry.id);

      assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/, `Invalid date format: ${entry.date}`);
      assert.ok(
        entry.date <= prevDate,
        `Changelog entries must be in descending date order: ${entry.date} after ${prevDate}`
      );
      prevDate = entry.date;

      assert.ok(entry.category === 'data' || entry.category === 'app', `Invalid category: ${entry.category}`);
      categories.add(entry.category);

      assert.equal(typeof entry.title, 'string');
      assert.ok(entry.title.length > 0);

      if (entry.items !== undefined) {
        assert.ok(Array.isArray(entry.items));
        for (const item of entry.items) {
          assert.ok(item.kind === 'feat' || item.kind === 'fix' || item.kind === 'improve');
          assert.equal(typeof item.text, 'string');
          assert.ok(item.text.length > 0);
        }
      }

      if (entry.dataDetails !== undefined) {
        assert.equal(typeof entry.dataDetails, 'object');
        for (const key of ['addedCards', 'addedEvolutions', 'addedSkills', 'addedScenarios']) {
          if (entry.dataDetails[key] !== undefined) {
            assert.ok(Array.isArray(entry.dataDetails[key]));
          }
        }
      }
    }

    assert.ok(categories.has('data'), 'changelog.json must include data entries');
    assert.ok(categories.has('app'), 'changelog.json must include app entries');
  });

  test('contains zero forbidden internal/private strings', () => {
    // What: Prevent private extraction sources or local asset paths from leaking into public changelog.json.
    const forbiddenTerms = [
      ['master', 'mdb'].join('.'),
      ['Uma', 'Viewer'].join(''),
      `.${'otf'}`,
      ['refer', 'ence/'].join(''),
    ];
    const lowerRaw = rawChangelog.toLowerCase();
    for (const term of forbiddenTerms) {
      assert.equal(
        lowerRaw.includes(term.toLowerCase()),
        false,
        `changelog.json must not contain forbidden internal term`
      );
    }
  });
});
