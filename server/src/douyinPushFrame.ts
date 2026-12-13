import zlib from 'node:zlib';
import {
  lookupKnownGift,
  type LiveEvent,
  type LiveUser,
} from '@livestock/shared';
import {
  GiftComboTracker,
  buildGiftComboKey,
  sanitizeHttpUrl,
} from './dycastIngress.js';

export const MAX_PUSH_FRAME_B64_LENGTH = 350_000; // ~256 KiB raw max
export const MAX_PUSH_FRAME_RAW_BYTES = 262_144; // 256 KiB
export const MAX_PUSH_FRAME_GUNZIP_BYTES = 1024 * 1024; // 1 MiB zip-bomb guard
export const MAX_DOUYIN_WIRE_LAG_MS = 30_000;
const MAX_DOUYIN_CLOCK_SKEW_MS = 60_000;
const MAX_PROTO_DEPTH = 16;

export interface DouyinPushFrameDecodeStats {
  /** Latest valid Douyin `Common.createTime` (epoch ms) observed in the decoded frame */
  douyinCreateTimeMs?: number;
  /** Computed Douyin-server-to-local wire lag in ms, clamped to `0..30000` when clock delta is within ±60s */
  wireLagMs?: number;
  /** Lowercased outer PushFrame payloadType (e.g. `'msg'`, `'hb'`, `'ack'`, `'close'`) when present */
  payloadType?: string;
  /** Number of outer Response messages decoded from the PushFrame payload */
  outerMessageCount?: number;
}
const MAX_PUSH_FRAME_MESSAGES = 500;
const MAX_USER_SEQ_ENTRIES = 12;
const NUMERIC_UID_RE = /^\d{6,24}$/;
const ASCII_TOKEN_RE = /^[A-Za-z0-9_.\-+/=]+$/;

let pushFrameFallbackSeq = 0;

/**
 * Minimal, zero-dependency, bounds-checked Proto3 wire reader with exact 64-bit BigInt varints
 * so 19-digit Douyin snowflake UIDs, roomIds, groupIds, and msgIds NEVER lose IEEE-754 precision.
 */
class ProtoReader {
  private readonly buf: Buffer;
  private pos: number;
  private readonly end: number;

  constructor(buf: Buffer, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }

  hasMore(): boolean {
    return this.pos < this.end;
  }

  readVarintBigInt(): bigint | null {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) {
        this.pos = this.end;
        return null;
      }
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return BigInt.asUintN(64, result);
      }
      shift += 7n;
    }
    this.pos = this.end;
    return null;
  }

  readUint64String(): string | null {
    const v = this.readVarintBigInt();
    return v === null ? null : v.toString(10);
  }

  readIntNumber(): number | null {
    const v = this.readVarintBigInt();
    if (v === null) return null;
    const signed = BigInt.asIntN(64, v);
    if (signed > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    if (signed < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
    return Number(signed);
  }

  readNonNegInt(): number | null {
    const n = this.readIntNumber();
    if (n === null) return null;
    return n >= 0 ? n : 0;
  }

  readBool(): boolean | null {
    const v = this.readVarintBigInt();
    return v === null ? null : v !== 0n;
  }

  readTag(): { fieldNumber: number; wireType: number } | null {
    const tag = this.readVarintBigInt();
    if (tag === null || tag === 0n || tag > 0xffffffffn) {
      this.pos = this.end;
      return null;
    }
    const tagNum = Number(tag);
    const fieldNumber = tagNum >>> 3;
    const wireType = tagNum & 7;
    if (fieldNumber <= 0) {
      this.pos = this.end;
      return null;
    }
    return { fieldNumber, wireType };
  }

  readBytes(): Buffer | null {
    const lenBig = this.readVarintBigInt();
    if (lenBig === null) return null;
    const remaining = this.end - this.pos;
    if (lenBig > BigInt(remaining)) {
      this.pos = this.end;
      return null;
    }
    const len = Number(lenBig);
    const sub = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return sub;
  }

  readString(): string | null {
    const sub = this.readBytes();
    return sub === null ? null : sub.toString('utf8');
  }

  skipField(wireType: number, fieldNumber: number, depth = 0): boolean {
    switch (wireType) {
      case 0:
        return this.readVarintBigInt() !== null;
      case 1:
        if (this.pos + 8 > this.end) {
          this.pos = this.end;
          return false;
        }
        this.pos += 8;
        return true;
      case 2:
        return this.readBytes() !== null;
      case 3: {
        if (depth >= MAX_PROTO_DEPTH) {
          this.pos = this.end;
          return false;
        }
        while (this.hasMore()) {
          const inner = this.readTag();
          if (!inner) return false;
          if (inner.wireType === 4) {
            if (inner.fieldNumber === fieldNumber) return true;
            this.pos = this.end;
            return false;
          }
          if (!this.skipField(inner.wireType, inner.fieldNumber, depth + 1)) {
            return false;
          }
        }
        this.pos = this.end;
        return false;
      }
      case 4:
        this.pos = this.end;
        return false;
      case 5:
        if (this.pos + 4 > this.end) {
          this.pos = this.end;
          return false;
        }
        this.pos += 4;
        return true;
      default:
        this.pos = this.end;
        return false;
    }
  }
}

interface DecodedPushFrame {
  logId?: string;
  payloadType: string;
  isGzipHeader: boolean;
  payload: Buffer | null;
}

interface DecodedOuterMessage {
  method: string;
  payload: Buffer | null;
  msgId?: string;
}

interface DecodedCommon {
  method?: string;
  msgId?: string;
  roomId?: string;
  createTimeMs?: number;
}

interface DecodedImage {
  firstUrl?: string;
  urls: string[];
  imageType?: number;
  contentName?: string;
  contentLevel?: number;
  alternativeText?: string;
}

interface DecodedFansClub {
  clubName?: string;
  level?: number;
  status?: 0 | 1 | 2;
  anchorId?: string;
}

interface DecodedGiftStruct {
  id?: string;
  name?: string;
  diamondCount?: number;
  giftType?: number;
  giftIcon?: string;
  combo?: boolean;
  hasComboField: boolean;
}

function asTriState(val: number | undefined): 0 | 1 | 2 | undefined {
  if (val === 0 || val === 1 || val === 2) return val;
  return undefined;
}

function normalizeDouyinCreateTimeMs(raw: number): number | undefined {
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  if (raw >= 1e12 && raw <= 1e13) {
    return Math.round(raw);
  }
  if (raw >= 1e9 && raw <= 1e10) {
    return Math.round(raw * 1000);
  }
  return undefined;
}

/**
 * Computes Douyin-server-to-local wire lag (`now - createTimeMs`), clamped to `0..30000` ms.
 * Returns `undefined` if `createTimeMs` is missing or clock delta exceeds ±60s so skewed clocks
 * never emit bogus telemetry.
 */
export function computeDouyinWireLagMs(
  createTimeMs: number | undefined,
  now: number
): number | undefined {
  if (
    typeof createTimeMs !== 'number' ||
    !Number.isFinite(createTimeMs) ||
    typeof now !== 'number' ||
    !Number.isFinite(now)
  ) {
    return undefined;
  }
  const delta = now - createTimeMs;
  if (Math.abs(delta) > MAX_DOUYIN_CLOCK_SKEW_MS) {
    return undefined;
  }
  return Math.max(0, Math.min(MAX_DOUYIN_WIRE_LAG_MS, Math.round(delta)));
}

function isNonZeroId(val: string | undefined): val is string {
  return typeof val === 'string' && val.length > 0 && val !== '0';
}

function isControlFreeUtf8(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b < 0x20 && b !== 0x09) return false;
  }
  return true;
}

function isLikelySecUidBuffer(buf: Buffer): boolean {
  if (buf.length < 8 || buf.length > 256) return false;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b < 0x21 || b > 0x7e) return false;
  }
  const s = buf.toString('utf8');
  return s.startsWith('MS4w') || (s.length >= 16 && ASCII_TOKEN_RE.test(s));
}

function lookupKnownGiftDiamonds(giftName: string): number {
  const matched = lookupKnownGift(giftName);
  return matched ? matched.diamonds : 1;
}

function decodeHeaderEntry(buf: Buffer): { key: string; value: string } {
  const r = new ProtoReader(buf);
  let key = '';
  let value = '';
  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;
    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      key = s;
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      value = s;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }
  return { key, value };
}

function decodePushFrameEnvelope(buf: Buffer): DecodedPushFrame {
  const r = new ProtoReader(buf);
  let logId: string | undefined;
  let payloadType = '';
  let isGzipHeader = false;
  let payload: Buffer | null = null;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 2 && tag.wireType === 0) {
      const id = r.readUint64String();
      if (id === null) break;
      if (isNonZeroId(id)) logId = id;
    } else if (tag.fieldNumber === 5 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      const header = decodeHeaderEntry(sub);
      if (
        header.key.toLowerCase() === 'compress_type' &&
        header.value.toLowerCase() === 'gzip'
      ) {
        isGzipHeader = true;
      }
    } else if (tag.fieldNumber === 7 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      payloadType = s;
    } else if (tag.fieldNumber === 8 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      payload = sub;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return { logId, payloadType, isGzipHeader, payload };
}

function decodeOuterMessage(buf: Buffer): DecodedOuterMessage {
  const r = new ProtoReader(buf);
  let method = '';
  let payload: Buffer | null = null;
  let msgId: string | undefined;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      method = s;
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      payload = sub;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const id = r.readUint64String();
      if (id === null) break;
      if (isNonZeroId(id)) msgId = id;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return { method, payload, msgId };
}

function decodeResponseMessages(buf: Buffer): DecodedOuterMessage[] {
  const r = new ProtoReader(buf);
  const messages: DecodedOuterMessage[] = [];

  while (r.hasMore() && messages.length < MAX_PUSH_FRAME_MESSAGES) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      messages.push(decodeOuterMessage(sub));
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return messages;
}

function decodeCommon(buf: Buffer): DecodedCommon {
  const r = new ProtoReader(buf);
  const common: DecodedCommon = {};

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      if (s) common.method = s;
    } else if (tag.fieldNumber === 2 && tag.wireType === 0) {
      const id = r.readUint64String();
      if (id === null) break;
      if (isNonZeroId(id)) common.msgId = id;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const id = r.readUint64String();
      if (id === null) break;
      if (isNonZeroId(id)) common.roomId = id;
    } else if (tag.fieldNumber === 4 && tag.wireType === 0) {
      const ts = r.readIntNumber();
      if (ts === null) break;
      const normalized = normalizeDouyinCreateTimeMs(ts);
      if (normalized !== undefined) {
        common.createTimeMs = normalized;
      }
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return common;
}

function decodeImageContent(buf: Buffer): {
  name?: string;
  level?: number;
  alternativeText?: string;
} {
  const r = new ProtoReader(buf);
  let name: string | undefined;
  let level: number | undefined;
  let alternativeText: string | undefined;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      const trimmed = s.trim();
      if (trimmed) name = trimmed;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      level = n;
    } else if (tag.fieldNumber === 4 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      const trimmed = s.trim();
      if (trimmed) alternativeText = trimmed;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return { name, level, alternativeText };
}

function decodeImage(buf: Buffer): DecodedImage {
  const r = new ProtoReader(buf);
  const urls: string[] = [];
  let firstUrl: string | undefined;
  let imageType: number | undefined;
  let contentName: string | undefined;
  let contentLevel: number | undefined;
  let alternativeText: string | undefined;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      if (urls.length < 8) {
        urls.push(s);
      }
      if (!firstUrl) {
        const safe = sanitizeHttpUrl(s);
        if (safe) firstUrl = safe;
      }
    } else if (tag.fieldNumber === 6 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      imageType = n;
    } else if (tag.fieldNumber === 8 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      const content = decodeImageContent(sub);
      if (content.name) contentName = content.name;
      if (content.level !== undefined) contentLevel = content.level;
      if (content.alternativeText) alternativeText = content.alternativeText;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return { firstUrl, urls, imageType, contentName, contentLevel, alternativeText };
}

function decodeFollowInfo(buf: Buffer): 0 | 1 | 2 | undefined {
  const r = new ProtoReader(buf);
  let followStatusF3: 0 | 1 | 2 | undefined;
  let followStatusF4: 0 | 1 | 2 | undefined;
  let invalidFollowStatus = false;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const n = r.readIntNumber();
      if (n === null) break;
      followStatusF3 = asTriState(n);
    } else if (tag.fieldNumber === 4 && tag.wireType === 0) {
      const n = r.readIntNumber();
      if (n === null) break;
      followStatusF4 = asTriState(n);
    } else if (tag.fieldNumber === 8 && tag.wireType === 0) {
      const b = r.readBool();
      if (b === null) break;
      invalidFollowStatus = b;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  if (invalidFollowStatus) return undefined;
  return followStatusF3 !== undefined ? followStatusF3 : followStatusF4;
}

function decodePayGrade(buf: Buffer): number | undefined {
  const r = new ProtoReader(buf);
  let level: number | undefined;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 6 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      level = n;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return level;
}

function decodeFansClubData(buf: Buffer): DecodedFansClub {
  const r = new ProtoReader(buf);
  const res: DecodedFansClub = {};

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      const trimmed = s.trim();
      if (trimmed) res.clubName = trimmed.slice(0, 32);
    } else if (tag.fieldNumber === 2 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      res.level = n;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const n = r.readIntNumber();
      if (n === null) break;
      res.status = asTriState(n);
    } else if (tag.fieldNumber === 6 && tag.wireType === 0) {
      const id = r.readUint64String();
      if (id === null) break;
      if (isNonZeroId(id)) res.anchorId = id;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return res;
}

function decodeFansClub(buf: Buffer): DecodedFansClub {
  const r = new ProtoReader(buf);
  let res: DecodedFansClub = {};

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      res = decodeFansClubData(sub);
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return res;
}

function decodeUserAttr(buf: Buffer): { isAdmin?: boolean } {
  const r = new ProtoReader(buf);
  let isAdmin: boolean | undefined;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 2 && tag.wireType === 0) {
      const b = r.readBool();
      if (b === null) break;
      isAdmin = b;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return { isAdmin };
}

function decodeUser(buf: Buffer, msgId: string): LiveUser {
  const r = new ProtoReader(buf);

  let numericUid: string | undefined;
  let shortId: string | undefined;
  let secUid: string | undefined;
  let nickName = '';
  let gender: 0 | 1 | 2 | undefined;
  let avatarUrl: string | undefined;
  let followStatus: 0 | 1 | 2 | undefined;
  let topLevelFollowStatus: 0 | 1 | 2 | undefined;
  let topLevelIsFollower = false;
  let payGrade: number | undefined;
  let consumeDiamondLevel: number | undefined;
  let fansClubName: string | undefined;
  let fansClubLevel: number | undefined;
  let fansClubStatus: 0 | 1 | 2 | undefined;
  let fansClubAnchorId: string | undefined;
  let isAdmin: boolean | undefined;
  let isRoomMember: boolean | undefined;
  let mysteryMan = 0;
  let explicitAnonymous = false;

  const badgeSet = new Set<string>();
  const badges: string[] = [];

  const applyBadgeImage = (img: DecodedImage): void => {
    if (img.imageType === 1 && img.contentLevel !== undefined && img.contentLevel > 0) {
      if (payGrade === undefined || img.contentLevel > payGrade) {
        payGrade = img.contentLevel;
      }
    } else if (
      (img.imageType === 7 || img.imageType === 51) &&
      img.contentLevel !== undefined &&
      img.contentLevel > 0
    ) {
      if (fansClubLevel === undefined || img.contentLevel > fansClubLevel) {
        fansClubLevel = img.contentLevel;
      }
      if (!fansClubName && img.contentName) {
        fansClubName = img.contentName.slice(0, 32);
      }
    } else if (img.imageType === 59) {
      isRoomMember = true;
      const isYearly = img.urls.some(
        (u) => u.includes('subscribe_new_yearly') || u.includes('yearly')
      );
      const vLabel = isYearly ? 'V年' : 'V';
      if (!badgeSet.has(vLabel) && badges.length < 12) {
        badgeSet.add(vLabel);
        badges.push(vLabel);
      }
    }

    const label = img.alternativeText || img.contentName;
    if (label && !badgeSet.has(label) && badges.length < 12) {
      badgeSet.add(label);
      badges.push(label);
    }
  };

  const applyFansClub = (fc: DecodedFansClub): void => {
    if (fc.clubName && !fansClubName) fansClubName = fc.clubName;
    if (fc.level !== undefined && (fansClubLevel === undefined || fc.level > fansClubLevel)) {
      fansClubLevel = fc.level;
    }
    if (fc.status !== undefined && fansClubStatus === undefined) {
      fansClubStatus = fc.status;
    }
    if (fc.anchorId && !fansClubAnchorId) fansClubAnchorId = fc.anchorId;
  };

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    switch (tag.fieldNumber) {
      case 1:
        if (tag.wireType === 0) {
          const id = r.readUint64String();
          if (id === null) break;
          if (isNonZeroId(id)) numericUid = id;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 2:
        if (tag.wireType === 0) {
          const id = r.readUint64String();
          if (id === null) break;
          if (isNonZeroId(id)) shortId = id;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 3:
        if (tag.wireType === 2) {
          const s = r.readString();
          if (s === null) break;
          nickName = s.trim();
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 4:
        if (tag.wireType === 0) {
          const n = r.readIntNumber();
          if (n === null) break;
          gender = asTriState(n);
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 9:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          const img = decodeImage(sub);
          if (img.firstUrl) avatarUrl = img.firstUrl;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 21:
      case 61:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          applyBadgeImage(decodeImage(sub));
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 22:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          followStatus = decodeFollowInfo(sub);
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 23:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          const lvl = decodePayGrade(sub);
          if (lvl !== undefined && (payGrade === undefined || lvl > payGrade)) {
            payGrade = lvl;
          }
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 24:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          applyFansClub(decodeFansClub(sub));
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 32:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          const attr = decodeUserAttr(sub);
          if (attr.isAdmin) isAdmin = true;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 38:
        if (tag.wireType === 2) {
          const s = r.readString();
          if (s === null) break;
          const trimmed = s.trim();
          if (trimmed && !shortId) shortId = trimmed;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 46:
        // Real 2026 Douyin wire sends secUid (ASCII "MS4w...") at f46; some proto variants
        // encode FansClub embedded message (starting with tag 0x0a) at f46. Distinguish cleanly!
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          if (isLikelySecUidBuffer(sub)) {
            secUid = sub.toString('utf8').trim();
          } else {
            applyFansClub(decodeFansClub(sub));
          }
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 66:
        if (tag.wireType === 0) {
          const n = r.readIntNumber();
          if (n === null) break;
          mysteryMan = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 71:
        if (tag.wireType === 0) {
          const b = r.readBool();
          if (b === null) break;
          explicitAnonymous = b;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 72:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          consumeDiamondLevel = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 1024:
        if (tag.wireType === 0) {
          const n = r.readIntNumber();
          if (n === null) break;
          topLevelFollowStatus = asTriState(n);
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 1028:
        // Real Douyin puts id_str (64-bit decimal string) at f1028; spec/older schemas put secUid.
        if (tag.wireType === 2) {
          const s = r.readString();
          if (s === null) break;
          const trimmed = s.trim();
          if (NUMERIC_UID_RE.test(trimmed)) {
            if (!numericUid) numericUid = trimmed;
          } else if (trimmed) {
            if (!secUid) secUid = trimmed;
          }
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      case 1029:
        if (tag.wireType === 0) {
          const b = r.readBool();
          if (b === null) break;
          topLevelIsFollower = b;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;

      default:
        if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return buildFinalUser();
        }
        break;
    }
  }

  return buildFinalUser();

  function buildFinalUser(): LiveUser {
    const resolvedFollowStatus =
      followStatus ?? topLevelFollowStatus ?? (topLevelIsFollower ? 1 : undefined);
    const resolvedPayGrade = payGrade ?? consumeDiamondLevel;
    const primaryId = numericUid ?? secUid ?? shortId ?? '';
    const isAnonymous = explicitAnonymous || mysteryMan === 2 || !primaryId;
    const userId = primaryId || `anon:${msgId}`;

    const user: LiveUser = {
      userId,
      nickname: (nickName || '抖音观众').slice(0, 64),
      isAnonymous,
      isBot: false,
    };
    if (numericUid) user.numericUid = numericUid;
    if (secUid) user.secUid = secUid;
    if (shortId) user.shortId = shortId;
    if (avatarUrl) user.avatarUrl = avatarUrl;
    if (gender !== undefined) user.gender = gender;
    if (resolvedFollowStatus !== undefined) user.followStatus = resolvedFollowStatus;
    if (resolvedPayGrade !== undefined) {
      user.payGrade = resolvedPayGrade;
      user.payLevel = resolvedPayGrade;
    }
    if (fansClubName) user.fansClubName = fansClubName;
    if (fansClubLevel !== undefined) user.fansClubLevel = fansClubLevel;
    if (fansClubStatus !== undefined) user.fansClubStatus = fansClubStatus;
    if (fansClubAnchorId) user.fansClubAnchorId = fansClubAnchorId;
    if (badges.length > 0) user.badges = badges;
    if (isRoomMember) user.isRoomMember = true;
    if (isAdmin) user.isAdmin = true;
    return user;
  }
}

function decodeGiftStruct(buf: Buffer): DecodedGiftStruct {
  const r = new ProtoReader(buf);
  let id: string | undefined;
  let nameF16: string | undefined;
  let nameF1Fallback: string | undefined;
  let diamondCount: number | undefined;
  let giftType: number | undefined;
  let giftIcon: string | undefined;
  let combo: boolean | undefined;
  let hasComboField = false;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    switch (tag.fieldNumber) {
      case 1:
        // Real 2026 Douyin f1 is Image (embedded protobuf starting with 0x0a);
        // simplified schemas may place UTF-8 gift name at f1.
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          if (sub.length > 0 && sub[0] === 0x0a) {
            const img = decodeImage(sub);
            if (img.firstUrl && !giftIcon) {
              giftIcon = img.firstUrl;
              break;
            }
          }
          if (sub.length > 0 && isControlFreeUtf8(sub)) {
            const candidate = sub.toString('utf8').trim();
            if (candidate && !candidate.startsWith('http://') && !candidate.startsWith('https://')) {
              nameF1Fallback = candidate;
            }
          }
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      case 5:
        if (tag.wireType === 0) {
          const v = r.readUint64String();
          if (v === null) break;
          if (isNonZeroId(v)) id = v;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      case 10:
        if (tag.wireType === 0) {
          const b = r.readBool();
          if (b === null) break;
          combo = b;
          hasComboField = true;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      case 11:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          giftType = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      case 12:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          diamondCount = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      case 16:
        if (tag.wireType === 2) {
          const s = r.readString();
          if (s === null) break;
          const trimmed = s.trim();
          if (trimmed) nameF16 = trimmed;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      case 21:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          const img = decodeImage(sub);
          if (img.firstUrl) giftIcon = img.firstUrl;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;

      default:
        if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return finalize();
        }
        break;
    }
  }

  return finalize();

  function finalize(): DecodedGiftStruct {
    return {
      id,
      name: nameF16 ?? nameF1Fallback,
      diamondCount,
      giftType,
      giftIcon,
      combo,
      hasComboField,
    };
  }
}

function resolveMsgMeta(
  common: DecodedCommon,
  outerMsgId: string | undefined,
  fallbackRoomId: string | undefined,
  now: number,
  onCreateTime?: (createTimeMs: number) => void
): { msgId: string; roomId?: string } {
  if (common.createTimeMs !== undefined && onCreateTime) {
    onCreateTime(common.createTimeMs);
  }
  const msgId =
    (isNonZeroId(common.msgId) ? common.msgId : undefined) ??
    (isNonZeroId(outerMsgId) ? outerMsgId : undefined) ??
    `ws_${now}_${++pushFrameFallbackSeq}`;
  const roomId =
    (isNonZeroId(common.roomId) ? common.roomId : undefined) ??
    (fallbackRoomId && fallbackRoomId.trim() ? fallbackRoomId.trim() : undefined);
  return { msgId, roomId };
}

function decodeChatMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent | null {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let userBuf: Buffer | null = null;
  let content = '';

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      common = decodeCommon(sub);
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      userBuf = sub;
    } else if (tag.fieldNumber === 3 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      content = s.trim().slice(0, 512);
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  if (!content) return null;
  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const user = userBuf
    ? decodeUser(userBuf, msgId)
    : { userId: `anon:${msgId}`, nickname: '抖音观众', isAnonymous: true, isBot: false };

  return {
    type: 'CHAT',
    msgId,
    source: 'browser-ingest',
    roomId,
    timestamp: now,
    user,
    content,
  };
}

function decodeGiftMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  giftTracker: GiftComboTracker,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent | null {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let msgGiftId: string | undefined;
  let fanTicketCount: number | undefined;
  let groupCountF4: number | undefined;
  let groupCountF10: number | undefined;
  let countF5 = 0;
  let countF6 = 0;
  let totalCountF29 = 0;
  let userBuf: Buffer | null = null;
  let repeatEndRaw = false;
  let groupId: string | undefined;
  let giftStruct: DecodedGiftStruct = { hasComboField: false };
  let sendType: number | undefined;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    switch (tag.fieldNumber) {
      case 1:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          common = decodeCommon(sub);
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 2:
        if (tag.wireType === 0) {
          const id = r.readUint64String();
          if (id === null) break;
          if (isNonZeroId(id)) msgGiftId = id;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 3:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          fanTicketCount = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 4:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          if (n > 0) groupCountF4 = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 5:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          countF5 = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 6:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          countF6 = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 7:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          userBuf = sub;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 9:
        if (tag.wireType === 0) {
          const b = r.readBool();
          if (b === null) break;
          repeatEndRaw = b;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 10:
        // Note: real Douyin f10 is length-delimited textEffect (wireType 2), while
        // brief schema uses varint groupCount (wireType 0) — checking wireType avoids any collision!
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          if (n > 0) groupCountF10 = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 11:
        if (tag.wireType === 0) {
          const id = r.readUint64String();
          if (id === null) break;
          if (isNonZeroId(id)) groupId = id;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 15:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          giftStruct = decodeGiftStruct(sub);
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 17:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          sendType = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 29:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          totalCountF29 = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      default:
        if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;
    }
  }

  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const user = userBuf
    ? decodeUser(userBuf, msgId)
    : { userId: `anon:${msgId}`, nickname: '抖音观众', isAnonymous: true, isBot: false };

  const giftName = (giftStruct.name ?? '').trim().slice(0, 64) || '礼物';
  const giftId = msgGiftId ?? giftStruct.id ?? giftName;
  const currCount = Math.max(countF5, countF6) || totalCountF29 || 1;
  const groupCount = Math.max(1, groupCountF4 ?? groupCountF10 ?? 1);
  const repeatEnd = repeatEndRaw || (giftStruct.hasComboField && giftStruct.combo === false);

  const userFallback = user.numericUid ?? user.secUid ?? (user.userId || msgId);
  const { key, explicitGroupId, hasExplicitGroup } = buildGiftComboKey(
    roomId ?? 'browser',
    giftId,
    groupId,
    userFallback
  );

  const delta = giftTracker.computeDelta(
    key,
    currCount,
    repeatEnd,
    now,
    groupCount,
    hasExplicitGroup
  );
  if (delta === null || delta <= 0) return null;

  const diamondCount =
    giftStruct.diamondCount !== undefined && giftStruct.diamondCount > 0
      ? giftStruct.diamondCount
      : lookupKnownGiftDiamonds(giftName);

  return {
    type: 'GIFT',
    msgId,
    source: 'browser-ingest',
    roomId,
    timestamp: now,
    user,
    giftId,
    giftName,
    giftIcon: giftStruct.giftIcon,
    count: delta,
    groupCount,
    diamondCount,
    totalDiamonds: diamondCount * delta,
    giftType: giftStruct.giftType,
    sendType,
    fanTicketCount,
    groupId: explicitGroupId,
    combo: !repeatEnd,
  };
}

function decodeLikeMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent | null {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let count = 1;
  let total: number | undefined;
  let userBuf: Buffer | null = null;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      common = decodeCommon(sub);
    } else if (tag.fieldNumber === 2 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      if (n > 0) count = n;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      if (n > 0) total = n;
    } else if (tag.fieldNumber === 5 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      userBuf = sub;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const user = userBuf
    ? decodeUser(userBuf, msgId)
    : { userId: `anon:${msgId}`, nickname: '抖音观众', isAnonymous: true, isBot: false };

  return {
    type: 'LIKE',
    msgId,
    source: 'browser-ingest',
    roomId,
    timestamp: now,
    user,
    count,
    ...(total !== undefined ? { total } : {}),
  };
}

function decodeMemberMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent | null {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let userBuf: Buffer | null = null;
  let memberCount: number | undefined;
  let isSetToAdmin = false;
  let isTopUser = false;
  let enterType: number | undefined;
  let userEnterTipType: number | undefined;
  let action: number | undefined;
  let hasEffectConfig = false;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    switch (tag.fieldNumber) {
      case 1:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          common = decodeCommon(sub);
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 2:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          userBuf = sub;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 3:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          if (n > 0) memberCount = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 5:
        if (tag.wireType === 0) {
          const b = r.readBool();
          if (b === null) break;
          isSetToAdmin = b;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 6:
        if (tag.wireType === 0) {
          const b = r.readBool();
          if (b === null) break;
          isTopUser = b;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 9:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          enterType = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 10:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          action = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 13:
      case 15:
        if (tag.wireType === 2) {
          const sub = r.readBytes();
          if (sub === null) break;
          if (sub.length > 0) hasEffectConfig = true;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      case 20:
        if (tag.wireType === 0) {
          const n = r.readNonNegInt();
          if (n === null) break;
          userEnterTipType = n;
        } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;

      default:
        if (!r.skipField(tag.wireType, tag.fieldNumber)) {
          return null;
        }
        break;
    }
  }

  // Filter non-enter administrative MemberMessages (e.g. action === 7 admin promotion or isSetToAdmin)
  if (isSetToAdmin) return null;
  if (action !== undefined && action !== 0 && action !== 1) return null;

  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const user = userBuf
    ? decodeUser(userBuf, msgId)
    : { userId: `anon:${msgId}`, nickname: '抖音观众', isAnonymous: true, isBot: false };
  const enterTipType = userEnterTipType ?? enterType;
  const hasVipEntranceEffect = hasEffectConfig || isTopUser;

  return {
    type: 'ENTER',
    msgId,
    source: 'browser-ingest',
    roomId,
    timestamp: now,
    user,
    enterAction: 1,
    ...(enterTipType !== undefined ? { enterTipType } : {}),
    ...(hasVipEntranceEffect ? { hasVipEntranceEffect: true } : {}),
    ...(isTopUser ? { isTopUser: true } : {}),
    ...(memberCount !== undefined ? { currentViewerCount: memberCount } : {}),
  };
}

function decodeSocialMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent | null {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let userBuf: Buffer | null = null;
  let shareType = 0;
  let action = 0;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      common = decodeCommon(sub);
    } else if (tag.fieldNumber === 2 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      userBuf = sub;
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const n = r.readIntNumber();
      if (n === null) break;
      shareType = n;
    } else if (tag.fieldNumber === 4 && tag.wireType === 0) {
      const n = r.readIntNumber();
      if (n === null) break;
      action = n;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  let eventType: 'FOLLOW' | 'SHARE' | null = null;
  if (action === 1) {
    eventType = 'FOLLOW';
  } else if (action === 3) {
    eventType = 'SHARE';
  } else if (action === 2) {
    // Unfollow — ignore
    return null;
  } else if (action === 0) {
    eventType = shareType > 0 ? 'SHARE' : 'FOLLOW';
  } else {
    return null;
  }

  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const user = userBuf
    ? decodeUser(userBuf, msgId)
    : { userId: `anon:${msgId}`, nickname: '抖音观众', isAnonymous: true, isBot: false };

  return {
    type: eventType,
    msgId,
    source: 'browser-ingest',
    roomId,
    timestamp: now,
    user,
  };
}

function decodeFansclubMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent | null {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let typeOrAction = 2;
  let content = '';
  let userBuf: Buffer | null = null;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      common = decodeCommon(sub);
    } else if (tag.fieldNumber === 2 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      typeOrAction = n;
    } else if (tag.fieldNumber === 3 && tag.wireType === 2) {
      const s = r.readString();
      if (s === null) break;
      content = s.trim();
    } else if (tag.fieldNumber === 4 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      userBuf = sub;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const baseUser = userBuf
    ? decodeUser(userBuf, msgId)
    : { userId: `anon:${msgId}`, nickname: '抖音观众', isAnonymous: true, isBot: false };

  const action: 'JOIN' | 'UPGRADE' =
    typeOrAction === 1 || content.includes('升级') ? 'UPGRADE' : 'JOIN';
  const lvlMatch = /(\d+)\s*级/.exec(content);
  const parsedLvl = lvlMatch ? Number(lvlMatch[1]) : 0;
  const level =
    Number.isFinite(parsedLvl) && parsedLvl > 0
      ? Math.floor(parsedLvl)
      : Math.max(1, baseUser.fansClubLevel ?? 1);

  return {
    type: 'FANSCLUB',
    msgId,
    source: 'browser-ingest',
    roomId,
    timestamp: now,
    user: {
      ...baseUser,
      fansClubLevel: Math.max(baseUser.fansClubLevel ?? 0, level),
      fansClubStatus: 1,
    },
    level,
    action,
  };
}

interface DecodedUserSeqContributor {
  userBuf: Buffer | null;
  isHidden: boolean;
}

function decodeRoomUserSeqContributor(buf: Buffer): DecodedUserSeqContributor {
  const r = new ProtoReader(buf);
  let userBuf: Buffer | null = null;
  let isHidden = false;

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 2 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      userBuf = sub;
    } else if (tag.fieldNumber === 5 && tag.wireType === 0) {
      const b = r.readBool();
      if (b === null) break;
      isHidden = b;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  return { userBuf, isHidden };
}

/**
 * Decodes Douyin `WebcastRoomUserSeqMessage` (periodic online audience list push)
 * into quiet `isPresenceSync: true` `ENTER` events so viewers who were already in the
 * room before collector attach (or whose initial enter event was missed) appear in the
 * spectator area immediately with 0 SQLite writes and 0 toast spam.
 */
function decodeRoomUserSeqMessage(
  buf: Buffer,
  outerMsgId: string | undefined,
  now: number,
  fallbackRoomId: string | undefined,
  onCreateTime?: (createTimeMs: number) => void
): LiveEvent[] {
  const r = new ProtoReader(buf);
  let common: DecodedCommon = {};
  let totalOnline: number | undefined;
  const contributorBufs: Buffer[] = [];

  while (r.hasMore()) {
    const tag = r.readTag();
    if (!tag) break;

    if (tag.fieldNumber === 1 && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      common = decodeCommon(sub);
    } else if ((tag.fieldNumber === 2 || tag.fieldNumber === 5) && tag.wireType === 2) {
      const sub = r.readBytes();
      if (sub === null) break;
      if (sub.length > 0 && contributorBufs.length < MAX_USER_SEQ_ENTRIES * 3) {
        contributorBufs.push(sub);
      }
    } else if (tag.fieldNumber === 3 && tag.wireType === 0) {
      const n = r.readNonNegInt();
      if (n === null) break;
      totalOnline = n;
    } else if (!r.skipField(tag.wireType, tag.fieldNumber)) {
      break;
    }
  }

  if (contributorBufs.length === 0) return [];

  const { msgId, roomId } = resolveMsgMeta(common, outerMsgId, fallbackRoomId, now, onCreateTime);
  const events: LiveEvent[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < contributorBufs.length && events.length < MAX_USER_SEQ_ENTRIES; i++) {
    const contributor = decodeRoomUserSeqContributor(contributorBufs[i]);
    if (contributor.isHidden || !contributor.userBuf || contributor.userBuf.length === 0) {
      continue;
    }
    const user = decodeUser(contributor.userBuf, `${msgId}_seq_${i}`);
    if (user.isAnonymous) continue;

    const dedupKey = user.numericUid || user.secUid || user.userId;
    if (!dedupKey || seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    events.push({
      type: 'ENTER',
      msgId: `${msgId}:seq:${dedupKey}`,
      source: 'browser-ingest',
      roomId,
      timestamp: now,
      user,
      enterAction: 1,
      isPresenceSync: true,
      ...(totalOnline !== undefined && totalOnline > 0 ? { currentViewerCount: totalOnline } : {}),
    });
  }

  return events;
}

/**
 * Decodes a raw binary Douyin Webcast `PushFrame` (gzip-compressed or uncompressed)
 * into canonical `LiveEvent[]` (`source: 'browser-ingest'`).
 *
 * Never throws on malformed/unknown frames or zip bombs (`maxOutputLength = 1 MiB`).
 */
export function decodeDouyinPushFrameBuffer(
  buf: Buffer,
  now = Date.now(),
  giftTracker?: GiftComboTracker,
  fallbackRoomId?: string,
  stats?: DouyinPushFrameDecodeStats
): LiveEvent[] {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_PUSH_FRAME_RAW_BYTES) {
    return [];
  }

  try {
    const frame = decodePushFrameEnvelope(buf);
    if (!frame.payload || frame.payload.length === 0) {
      return [];
    }

    const pt = frame.payloadType.toLowerCase();
    if (stats && pt) {
      stats.payloadType = pt;
    }
    if (pt === 'hb' || pt === 'ack' || pt === 'close') {
      if (stats) {
        stats.outerMessageCount = 0;
      }
      return [];
    }

    const hasGzipMagic =
      frame.payload.length >= 2 && frame.payload[0] === 0x1f && frame.payload[1] === 0x8b;
    let responseBuf: Buffer;
    if (frame.isGzipHeader || hasGzipMagic) {
      responseBuf = zlib.gunzipSync(frame.payload, {
        maxOutputLength: MAX_PUSH_FRAME_GUNZIP_BYTES,
      });
    } else {
      responseBuf = frame.payload;
    }

    if (responseBuf.length === 0) {
      return [];
    }

    const outerMessages = decodeResponseMessages(responseBuf);
    if (stats) {
      stats.outerMessageCount = outerMessages.length;
    }
    if (outerMessages.length === 0) {
      return [];
    }

    const tracker = giftTracker ?? new GiftComboTracker();
    const events: LiveEvent[] = [];
    let latestCreateTimeMs: number | undefined;
    let latestValidLagCreateTimeMs: number | undefined;
    const recordCreateTime = stats
      ? (createTimeMs: number) => {
          if (latestCreateTimeMs === undefined || createTimeMs > latestCreateTimeMs) {
            latestCreateTimeMs = createTimeMs;
          }
          if (
            computeDouyinWireLagMs(createTimeMs, now) !== undefined &&
            (latestValidLagCreateTimeMs === undefined || createTimeMs > latestValidLagCreateTimeMs)
          ) {
            latestValidLagCreateTimeMs = createTimeMs;
          }
        }
      : undefined;

    for (const msg of outerMessages) {
      if (!msg.method || !msg.payload || msg.payload.length === 0) continue;
      try {
        let ev: LiveEvent | null = null;
        switch (msg.method) {
          case 'WebcastChatMessage':
          case 'WebcastEmojiChatMessage':
            ev = decodeChatMessage(msg.payload, msg.msgId, now, fallbackRoomId, recordCreateTime);
            break;
          case 'WebcastGiftMessage':
            ev = decodeGiftMessage(
              msg.payload,
              msg.msgId,
              now,
              tracker,
              fallbackRoomId,
              recordCreateTime
            );
            break;
          case 'WebcastLikeMessage':
            ev = decodeLikeMessage(msg.payload, msg.msgId, now, fallbackRoomId, recordCreateTime);
            break;
          case 'WebcastMemberMessage':
            ev = decodeMemberMessage(msg.payload, msg.msgId, now, fallbackRoomId, recordCreateTime);
            break;
          case 'WebcastSocialMessage':
            ev = decodeSocialMessage(msg.payload, msg.msgId, now, fallbackRoomId, recordCreateTime);
            break;
          case 'WebcastFansclubMessage':
            ev = decodeFansclubMessage(
              msg.payload,
              msg.msgId,
              now,
              fallbackRoomId,
              recordCreateTime
            );
            break;
          case 'WebcastRoomUserSeqMessage': {
            const seqEvents = decodeRoomUserSeqMessage(
              msg.payload,
              msg.msgId,
              now,
              fallbackRoomId,
              recordCreateTime
            );
            for (const seqEv of seqEvents) {
              events.push(seqEv);
            }
            ev = null;
            break;
          }
          default:
            ev = null;
            break;
        }
        if (ev) {
          events.push(ev);
        }
      } catch {
        // Isolate malformed inner webcast message so sibling messages still decode cleanly
      }
    }

    if (stats) {
      const chosenCreateTimeMs = latestValidLagCreateTimeMs ?? latestCreateTimeMs;
      if (chosenCreateTimeMs !== undefined) {
        stats.douyinCreateTimeMs = chosenCreateTimeMs;
        const wireLagMs = computeDouyinWireLagMs(chosenCreateTimeMs, now);
        if (wireLagMs !== undefined) {
          stats.wireLagMs = wireLagMs;
        }
      }
    }

    return events;
  } catch {
    return [];
  }
}

/**
 * Decodes a base64-encoded Douyin Webcast `PushFrame` into canonical `LiveEvent[]`.
 * Enforces strict size ceiling (`MAX_PUSH_FRAME_B64_LENGTH = 350_000`) and 1 MiB gunzip guard.
 */
export function decodeDouyinPushFrameBase64(
  b64: string,
  now = Date.now(),
  giftTracker?: GiftComboTracker,
  fallbackRoomId?: string,
  stats?: DouyinPushFrameDecodeStats
): LiveEvent[] {
  if (typeof b64 !== 'string' || b64.length === 0 || b64.length > MAX_PUSH_FRAME_B64_LENGTH) {
    return [];
  }
  const trimmed = b64.trim();
  if (!trimmed || trimmed.length > MAX_PUSH_FRAME_B64_LENGTH) {
    return [];
  }

  try {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 0 || buf.length > MAX_PUSH_FRAME_RAW_BYTES) {
      return [];
    }
    return decodeDouyinPushFrameBuffer(buf, now, giftTracker, fallbackRoomId, stats);
  } catch {
    return [];
  }
}
