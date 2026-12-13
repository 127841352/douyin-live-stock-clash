import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { ACHIEVEMENT_BADGES, ECONOMY } from '@livestock/shared';
import { CareerRepository, resolveCanonicalIdentity } from './careerRepository.js';

describe('CareerRepository V2 (viewer_wallets, identity_aliases, WAL batching & bot exclusion)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves identities with strict priority: uid: > sec: > nick:, isolating anon:<msgId> and bot:', () => {
    const idUid = resolveCanonicalIdentity(
      {
        userId: 'MS4wLjABAAAA_sec123456',
        numericUid: '7312345678901234567',
        secUid: 'MS4wLjABAAAA_sec123456',
        nickname: '老王',
      },
      'dyhub',
      'm1'
    );
    expect(idUid.canonicalId).toBe('uid:7312345678901234567');
    expect(idUid.tier).toBe('UID');
    expect(idUid.persistable).toBe(true);
    expect(idUid.eligibleForLifetimeBonus).toBe(true);

    const idSec = resolveCanonicalIdentity(
      { userId: 'MS4wLjABAAAA_onlysec1234', secUid: 'MS4wLjABAAAA_onlysec1234', nickname: '小美' },
      'dyhub',
      'm2'
    );
    expect(idSec.canonicalId).toBe('sec:MS4wLjABAAAA_onlysec1234');
    expect(idSec.tier).toBe('SEC_UID');
    expect(idSec.persistable).toBe(true);
    expect(idSec.eligibleForLifetimeBonus).toBe(true);

    const idNick = resolveCanonicalIdentity(
      { userId: 'dom:热心观众', nickname: '热心观众' },
      'browser-ingest',
      'm3',
      'room_1'
    );
    expect(idNick.canonicalId.startsWith('nick:')).toBe(true);
    expect(idNick.tier).toBe('WEAK_NICK');
    expect(idNick.persistable).toBe(true);
    expect(idNick.eligibleForLifetimeBonus).toBe(false);

    const idAnon1 = resolveCanonicalIdentity(
      { userId: '7312345678901234567', numericUid: '7312345678901234567', nickname: '神秘人', isAnonymous: true },
      'dyhub',
      'msg_anon_1'
    );
    const idAnon2 = resolveCanonicalIdentity(
      { userId: '7312345678901234567', numericUid: '7312345678901234567', nickname: '神秘人', isAnonymous: true },
      'dyhub',
      'msg_anon_2'
    );
    expect(idAnon1.canonicalId).toBe('anon:msg_anon_1');
    expect(idAnon2.canonicalId).toBe('anon:msg_anon_2');
    expect(idAnon1.persistable).toBe(false);

    const idBot = resolveCanonicalIdentity(
      { userId: 'sim_bot_1', nickname: 'K线画图大师', isBot: true },
      'simulator',
      'm4'
    );
    expect(idBot.canonicalId).toBe('bot:sim_bot_1');
    expect(idBot.tier).toBe('BOT');
    expect(idBot.persistable).toBe(false);
  });

  it('merges cross-bridge identities via identity_aliases and preserves wallets across nickname changes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-v2-alias-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'livestock.db');
    const now = 1_700_000_000_000;

    const repo1 = new CareerRepository(dbFile);

    // Day 1: viewer enters via dycast (numericUid only) and earns +500 score -> 1,500
    const id1 = repo1.resolveIdentity(
      { userId: '7312345678901234567', numericUid: '7312345678901234567', nickname: '烤冷面新人' },
      'dycast'
    );
    repo1.stageWalletMutation(
      {
        canonicalId: id1.canonicalId,
        identityTier: 'UID',
        numericUid: id1.numericUid,
        nickname: '烤冷面新人',
        balance: 1_500,
        peakBalance: 1_500,
        lifetimeTradingPnl: 500,
        totalBailoutReceived: 0,
        claimedFollowAt: now,
        fansClubLevel: 0,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 400,
        totalRounds: 1,
        bestRoundRoi: 0.5,
        championships: 1,
        top3Count: 1,
        liquidationCount: 0,
        winStreak: 1,
        badges: [ACHIEVEMENT_BADGES.CHAMPION.id],
        firstSeenAt: now,
        lastActiveAt: now,
        updatedAt: now,
      },
      {
        idempotencyKey: `follow:${id1.canonicalId}`,
        canonicalId: id1.canonicalId,
        eventType: 'FOLLOW_BONUS',
        delta: 200,
        balanceAfter: 1_500,
        createdAt: now,
      }
    );
    expect(repo1.flushDirtyWallets()).toBe(1);
    repo1.close();

    // Day 2: reopen DB, same viewer returns via dyhub with numericUid + secUid AND new nickname!
    const repo2 = new CareerRepository(dbFile);
    const id2 = repo2.resolveIdentity(
      {
        userId: '7312345678901234567',
        numericUid: '7312345678901234567',
        secUid: 'MS4wLjABAAAA_crossbridge_99',
        nickname: '深V逆转大师',
      },
      'dyhub'
    );
    expect(id2.canonicalId).toBe('uid:7312345678901234567');
    const found = repo2.peekWallet(id2)!;
    expect(found).not.toBeNull();
    expect(found.balance).toBe(1_500);
    expect(found.claimedFollowAt).toBe(now);

    // Bind secUid alias and update nickname
    repo2.stageWalletMutation(
      { ...found, nickname: '深V逆转大师', secUid: id2.secUid, updatedAt: now + 5000 },
      undefined,
      [{ aliasKey: `sec:${id2.secUid}`, source: 'dyhub' }]
    );
    repo2.flushDirtyWallets();
    expect(repo2.getAliasCount()).toBeGreaterThanOrEqual(1);

    // Day 3: a bridge sending ONLY secUid resolves back to the exact same uid: wallet!
    const id3 = repo2.resolveIdentity(
      { userId: 'MS4wLjABAAAA_crossbridge_99', secUid: 'MS4wLjABAAAA_crossbridge_99', nickname: '深V逆转大师' },
      'douyin-barrage-grab'
    );
    expect(id3.canonicalId).toBe('uid:7312345678901234567');
    expect(repo2.peekWallet(id3)?.balance).toBe(1_500);

    repo2.close();
  });

  it('physically excludes AI bots from viewer_wallets, wallet_ledger, career & wealth leaderboards', () => {
    const repo = new CareerRepository(':memory:');
    const now = 1_700_000_000_000;

    // Attempt to create & settle both a real viewer and a bot
    repo.getOrCreateProfile('bot:sim_bot_1', '机器人甲', undefined, now, true);
    repo.recordRoundSettlement(
      {
        stockCode: '#01',
        stockName: '🍜 深夜烤冷面热度',
        openPrice: 100,
        closePrice: 108,
        changePct: 0.08,
        totalVolume: 20_000,
        totalTrades: 10,
        winnerUserId: 'uid:7310000000000000001',
        winnerNickname: '真实盘手',
        winnerRoi: 0.32,
        finishedAt: now,
      },
      [
        {
          userId: 'uid:7310000000000000001',
          nickname: '真实盘手',
          isBot: false,
          isMaterialized: true,
          tableBuyIn: 1_000,
          walletBalanceAfter: 1_320,
          roundPnl: 320,
          roundRoi: 0.32,
          rank: 1,
          liquidations: 0,
          isMarketMaker: true,
          usedTenX: false,
          hitFloorToCeiling: false,
          hitCeilingToFloor: false,
        },
        {
          userId: 'bot:sim_bot_1',
          nickname: '机器人甲',
          isBot: true,
          isMaterialized: true,
          tableBuyIn: 1_000,
          walletBalanceAfter: 1_500,
          roundPnl: 500,
          roundRoi: 0.5,
          rank: 1,
          liquidations: 0,
          isMarketMaker: false,
          usedTenX: false,
          hitFloorToCeiling: false,
          hitCeilingToFloor: false,
        },
      ]
    );

    expect(repo.getWalletCount()).toBe(1);
    const careerBoard = repo.getCareerLeaderboard(10);
    expect(careerBoard).toHaveLength(1);
    expect(careerBoard[0].userId).toBe('uid:7310000000000000001');
    expect(careerBoard[0].isBot).toBe(false);
    expect(careerBoard[0].totalScore).toBe(1_320);

    const wealthBoard = repo.getWealthLeaderboard(10);
    expect(wealthBoard).toHaveLength(1);
    expect(wealthBoard[0].totalScore).toBe(1_320);

    repo.resetSeason();
    expect(repo.getWalletCount()).toBe(0);
    expect(repo.getCareerLeaderboard(10)).toEqual([]);
    expect(repo.getRecentRounds(10)).toEqual([]);

    repo.close();
  });

  it('safely migrates legacy V1 career_profiles DB into viewer_wallets while stripping bots', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-legacy-v1-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'legacy.db');

    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE career_profiles (
        user_id TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        avatar_url TEXT,
        is_bot INTEGER NOT NULL DEFAULT 0,
        career_exp INTEGER NOT NULL DEFAULT 0,
        total_rounds INTEGER NOT NULL DEFAULT 0,
        total_profit REAL NOT NULL DEFAULT 0,
        best_round_roi REAL NOT NULL DEFAULT 0,
        championships INTEGER NOT NULL DEFAULT 0,
        top3_count INTEGER NOT NULL DEFAULT 0,
        liquidation_count INTEGER NOT NULL DEFAULT 0,
        win_streak INTEGER NOT NULL DEFAULT 0,
        badges_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      );
      INSERT INTO career_profiles (user_id, nickname, is_bot, career_exp, total_rounds, total_profit, updated_at)
      VALUES ('7319999999999999999', '老玩家小王', 0, 1800, 5, 1200, 1700000000000);
      INSERT INTO career_profiles (user_id, nickname, is_bot, career_exp, total_rounds, total_profit, updated_at)
      VALUES ('sim_bot_1', '旧机器人', 1, 9999, 50, 99999, 1700000000000);
    `);
    rawDb.close();

    const repo = new CareerRepository(dbFile);
    const board = repo.getCareerLeaderboard(10);
    expect(board).toHaveLength(1);
    expect(board[0].userId).toBe('uid:7319999999999999999');
    expect(board[0].careerExp).toBe(1800);
    expect(board[0].totalScore).toBe(ECONOMY.INITIAL_SCORE);
    repo.close();
  });

  it('excludes zero-trade campers from championships, top3Count, CHAMPION badge, and podium EXP', () => {
    const repo = new CareerRepository(':memory:');
    const now = 1_700_000_000_000;

    repo.recordRoundSettlement(
      {
        stockCode: '#02',
        stockName: '🧋 秋天第一杯奶茶',
        openPrice: 100,
        closePrice: 96,
        changePct: -0.04,
        totalVolume: 10_000,
        totalTrades: 2,
        finishedAt: now,
      },
      [
        {
          userId: 'uid:7310000000000000777',
          nickname: '摸鱼围观客',
          isBot: false,
          isMaterialized: true,
          tableBuyIn: 1_000,
          walletBalanceAfter: 1_000,
          roundPnl: 0,
          roundRoi: 0,
          rank: 1,
          liquidations: 0,
          tradedThisRound: false,
          isMarketMaker: false,
          usedTenX: false,
          hitFloorToCeiling: false,
          hitCeilingToFloor: false,
        },
        {
          userId: 'uid:7310000000000000778',
          nickname: '盈利盘手',
          isBot: false,
          isMaterialized: true,
          tableBuyIn: 1_000,
          walletBalanceAfter: 1_250,
          roundPnl: 250,
          roundRoi: 0.25,
          rank: 2,
          liquidations: 0,
          tradedThisRound: true,
          isMarketMaker: false,
          usedTenX: false,
          hitFloorToCeiling: false,
          hitCeilingToFloor: false,
        },
      ]
    );

    const camper = repo.peekWallet({
      canonicalId: 'uid:7310000000000000777',
      tier: 'UID',
      numericUid: '7310000000000000777',
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: true,
    })!;
    expect(camper.championships).toBe(0);
    expect(camper.top3Count).toBe(0);
    expect(camper.badges).not.toContain(ACHIEVEMENT_BADGES.CHAMPION.id);
    expect(camper.careerExp).toBe(10);

    const winner = repo.peekWallet({
      canonicalId: 'uid:7310000000000000778',
      tier: 'UID',
      numericUid: '7310000000000000778',
      isBot: false,
      persistable: true,
      eligibleForLifetimeBonus: true,
    })!;
    expect(winner.top3Count).toBe(1);
    expect(winner.careerExp).toBeGreaterThan(200);
    repo.close();
  });

  it('listWallets flushes dirty updates, excludes bots, orders by balance/updatedAt, clamps limit, and searches nickname/ids/shortTag', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-list-wallets-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'livestock.db');
    const now = 1_700_000_000_000;

    const repo = new CareerRepository(dbFile);

    // Seed 3 real wallets (leave the 3rd dirty/unflushed in RAM cache!)
    repo.stageWalletMutation({
      canonicalId: 'uid:7310000000000001111',
      identityTier: 'UID',
      numericUid: '7310000000000001111',
      secUid: 'MS4wLjABAAAA_alpha_sec',
      nickname: 'Alpha牛散',
      balance: 2_000,
      peakBalance: 2_500,
      lifetimeTradingPnl: 400,
      totalBailoutReceived: 0,
      fansClubLevel: 3,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 300,
      totalRounds: 2,
      bestRoundRoi: 0.4,
      championships: 1,
      top3Count: 2,
      liquidationCount: 0,
      winStreak: 1,
      badges: [],
      firstSeenAt: now - 10_000,
      lastActiveAt: now - 1_000,
      updatedAt: now - 1_000,
    });
    repo.stageWalletMutation({
      canonicalId: 'sec:MS4wLjABAAAA_beta_9z8x',
      identityTier: 'SEC_UID',
      secUid: 'MS4wLjABAAAA_beta_9z8x',
      nickname: '烤冷面大侠',
      balance: 5_000,
      peakBalance: 5_000,
      lifetimeTradingPnl: 1_200,
      totalBailoutReceived: 0,
      fansClubLevel: 1,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 600,
      totalRounds: 4,
      bestRoundRoi: 0.7,
      championships: 2,
      top3Count: 3,
      liquidationCount: 0,
      winStreak: 2,
      badges: [],
      firstSeenAt: now - 20_000,
      lastActiveAt: now - 500,
      updatedAt: now - 500,
    });
    repo.flushDirtyWallets();

    // Manually insert stray bot rows directly in SQLite to ensure listWallets & getWalletCount exclude them
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      INSERT INTO viewer_wallets (
        canonical_id, identity_tier, nickname, balance, peak_balance,
        first_seen_at, last_active_at, updated_at
      ) VALUES
        ('bot:sim_bot_alpha', 'SEC_UID', '假人一号', 999999, 999999, ${now}, ${now}, ${now}),
        ('sim_bot_legacy_2', 'SEC_UID', '旧假人二号', 888888, 888888, ${now}, ${now}, ${now});
    `);
    rawDb.close();

    // Stage 3rd real wallet WITHOUT flushing manually (same balance as Alpha, newer updatedAt)
    repo.stageWalletMutation({
      canonicalId: 'uid:7310000000000002222',
      identityTier: 'UID',
      numericUid: '7310000000000002222',
      nickname: '晚来新星',
      balance: 2_000,
      peakBalance: 2_000,
      lifetimeTradingPnl: 0,
      totalBailoutReceived: 0,
      fansClubLevel: 0,
      dailyBailoutCount: 0,
      seasonId: 1,
      careerExp: 50,
      totalRounds: 1,
      bestRoundRoi: 0.1,
      championships: 0,
      top3Count: 0,
      liquidationCount: 0,
      winStreak: 0,
      badges: [],
      firstSeenAt: now,
      lastActiveAt: now,
      updatedAt: now,
    });
    expect(repo.getDirtyWalletCount()).toBe(1);

    // listWallets flushes dirty wallet, excludes bots, orders by balance DESC, updated_at DESC
    const all = repo.listWallets();
    expect(repo.getDirtyWalletCount()).toBe(0);
    expect(all.map((w) => w.canonicalId)).toEqual([
      'sec:MS4wLjABAAAA_beta_9z8x',
      'uid:7310000000000002222',
      'uid:7310000000000001111',
    ]);
    expect(repo.getWalletCount()).toBe(3);

    // Limit clamping (0 -> 1, 2 -> 2)
    expect(repo.listWallets({ limit: 0 })).toHaveLength(1);
    expect(repo.listWallets({ limit: 2 })).toHaveLength(2);

    // Case-insensitive search across nickname, numeric_uid, sec_uid, canonical_id, and 4-char short tag
    expect(repo.listWallets({ query: 'alpha' }).map((w) => w.canonicalId)).toEqual([
      'uid:7310000000000001111',
    ]);
    expect(repo.listWallets({ query: '烤冷面' }).map((w) => w.canonicalId)).toEqual([
      'sec:MS4wLjABAAAA_beta_9z8x',
    ]);
    expect(repo.listWallets({ query: '7310000000000002222' }).map((w) => w.canonicalId)).toEqual([
      'uid:7310000000000002222',
    ]);
    expect(repo.listWallets({ query: 'ALPHA_SEC' }).map((w) => w.canonicalId)).toEqual([
      'uid:7310000000000001111',
    ]);
    expect(repo.listWallets({ query: '#9Z8X' }).map((w) => w.canonicalId)).toEqual([
      'sec:MS4wLjABAAAA_beta_9z8x',
    ]);
    expect(repo.listWallets({ query: '1111' }).map((w) => w.canonicalId)).toEqual([
      'uid:7310000000000001111',
    ]);
    // SQL LIKE wildcard characters must not match unrelated wallets
    expect(repo.listWallets({ query: '%' })).toEqual([]);

    repo.close();
  });

  it('adjustWalletBalance handles SET, DELTA +/-, clamping, alias lookup, ADMIN_ADJUST ledger persistence, and error cases', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-adjust-wallet-'));
    tempDirs.push(tmp);
    const dbFile = path.join(tmp, 'livestock.db');
    const now = 1_700_000_000_000;

    const repo = new CareerRepository(dbFile);
    const cid = 'uid:7310000000000005555';
    const secAlias = 'sec:MS4wLjABAAAA_alias_5555';

    // Stage wallet + alias without flushing first — adjustWalletBalance must flush automatically!
    repo.stageWalletMutation(
      {
        canonicalId: cid,
        identityTier: 'UID',
        numericUid: '7310000000000005555',
        secUid: 'MS4wLjABAAAA_alias_5555',
        nickname: '积分测试员',
        balance: 1_000,
        peakBalance: 1_000,
        lifetimeTradingPnl: 0,
        totalBailoutReceived: 0,
        fansClubLevel: 2,
        dailyBailoutCount: 0,
        seasonId: 1,
        careerExp: 100,
        totalRounds: 1,
        bestRoundRoi: 0,
        championships: 0,
        top3Count: 0,
        liquidationCount: 0,
        winStreak: 0,
        badges: [],
        firstSeenAt: now,
        lastActiveAt: now,
        updatedAt: now,
      },
      undefined,
      [{ aliasKey: secAlias, source: 'dyhub' }]
    );

    const v0 = repo.dataVersion;

    // 1. SET higher balance
    const setRes = repo.adjustWalletBalance({
      canonicalId: cid,
      mode: 'SET',
      amount: 3_500.5,
      reason: '主播活动奖励',
      now: now + 1_000,
    });
    expect(setRes.previousBalance).toBe(1_000);
    expect(setRes.delta).toBe(2_500.5);
    expect(setRes.record.balance).toBe(3_500.5);
    expect(setRes.record.peakBalance).toBe(3_500.5);
    expect(setRes.record.updatedAt).toBe(now + 1_000);
    expect(repo.dataVersion).toBeGreaterThan(v0);

    // 2. DELTA positive via identity_aliases fallback
    const deltaPos = repo.adjustWalletBalance({
      canonicalId: secAlias,
      mode: 'DELTA',
      amount: 500,
      reason: '别名补发',
      now: now + 2_000,
    });
    expect(deltaPos.record.canonicalId).toBe(cid);
    expect(deltaPos.previousBalance).toBe(3_500.5);
    expect(deltaPos.delta).toBe(500);
    expect(deltaPos.record.balance).toBe(4_000.5);
    expect(deltaPos.record.peakBalance).toBe(4_000.5);

    // 3. DELTA negative (preserves peakBalance!)
    const deltaNeg = repo.adjustWalletBalance({
      canonicalId: cid,
      mode: 'DELTA',
      amount: -1_000.5,
      reason: '误发扣回',
      now: now + 3_000,
    });
    expect(deltaNeg.previousBalance).toBe(4_000.5);
    expect(deltaNeg.delta).toBe(-1_000.5);
    expect(deltaNeg.record.balance).toBe(3_000);
    expect(deltaNeg.record.peakBalance).toBe(4_000.5);

    // 4. DELTA negative exceeding balance clamps cleanly at 0
    const clampZero = repo.adjustWalletBalance({
      canonicalId: cid,
      mode: 'DELTA',
      amount: -99_999,
      reason: '归零测试',
      now: now + 4_000,
    });
    expect(clampZero.previousBalance).toBe(3_000);
    expect(clampZero.delta).toBe(-3_000);
    expect(clampZero.record.balance).toBe(0);
    expect(clampZero.record.peakBalance).toBe(4_000.5);

    // 5. SET exceeding max clamps cleanly at 99_999_999
    const clampMax = repo.adjustWalletBalance({
      canonicalId: cid,
      mode: 'SET',
      amount: 500_000_000,
      now: now + 5_000,
    });
    expect(clampMax.record.balance).toBe(99_999_999);
    expect(clampMax.record.peakBalance).toBe(99_999_999);

    // 6. Error cases
    expect(() =>
      repo.adjustWalletBalance({ canonicalId: 'uid:9999999999999999999', mode: 'SET', amount: 100 })
    ).toThrow('WALLET_NOT_FOUND');
    expect(() =>
      repo.adjustWalletBalance({ canonicalId: 'bot:sim_bot_1', mode: 'SET', amount: 100 })
    ).toThrow('WALLET_NOT_FOUND');
    expect(() =>
      repo.adjustWalletBalance({ canonicalId: cid, mode: 'SET', amount: Number.NaN })
    ).toThrow();

    // 7. Verify wallet_ledger persisted all 5 ADMIN_ADJUST audit rows with exact meta_json
    repo.close();
    const rawDb = new DatabaseSync(dbFile);
    const ledgerRows = rawDb
      .prepare(
        `SELECT canonical_id, event_type, delta, balance_after, meta_json, created_at
         FROM wallet_ledger
         WHERE event_type = 'ADMIN_ADJUST'
         ORDER BY ledger_id ASC`
      )
      .all() as Array<{
      canonical_id: string;
      event_type: string;
      delta: number;
      balance_after: number;
      meta_json: string;
      created_at: number;
    }>;
    rawDb.close();

    expect(ledgerRows).toHaveLength(5);
    expect(ledgerRows[0]).toMatchObject({
      canonical_id: cid,
      event_type: 'ADMIN_ADJUST',
      delta: 2_500.5,
      balance_after: 3_500.5,
      created_at: now + 1_000,
    });
    expect(JSON.parse(ledgerRows[0].meta_json)).toEqual({ mode: 'SET', reason: '主播活动奖励' });

    expect(ledgerRows[1]).toMatchObject({
      canonical_id: cid,
      event_type: 'ADMIN_ADJUST',
      delta: 500,
      balance_after: 4_000.5,
    });
    expect(JSON.parse(ledgerRows[1].meta_json)).toEqual({ mode: 'DELTA', reason: '别名补发' });

    expect(ledgerRows[3]).toMatchObject({
      canonical_id: cid,
      event_type: 'ADMIN_ADJUST',
      delta: -3_000,
      balance_after: 0,
    });
    expect(JSON.parse(ledgerRows[3].meta_json)).toEqual({ mode: 'DELTA', reason: '归零测试' });

    expect(ledgerRows[4]).toMatchObject({
      canonical_id: cid,
      event_type: 'ADMIN_ADJUST',
      delta: 99_999_999,
      balance_after: 99_999_999,
    });
    expect(JSON.parse(ledgerRows[4].meta_json)).toEqual({ mode: 'SET' });
  });
});
