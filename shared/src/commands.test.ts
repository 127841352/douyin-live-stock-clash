import { describe, expect, it } from 'vitest';
import { COMMAND_HELP_ITEMS, parseDanmakuCommand } from './commands.js';
import { containsForbiddenStageText, formatShortViewerId } from './safety.js';

describe('parseDanmakuCommand (V2 intuitive 1=BUY / 2=SHORT / 3=CLOSE)', () => {
  it('parses V2 core simplified commands and pure-game 上冲/下压/落袋 & legacy synonyms', () => {
    // 1 / 买涨 / 买涨队 / 上冲 / 上冲队 / 红 / 红队 / 冲 / 冲锋 + legacy 多 / 涨 / 拉升 / 看涨 / 抄底 => BUY
    for (const text of [
      '1',
      '１',
      '买涨',
      '买涨队',
      '1买涨',
      '1 买涨',
      '扣1买涨',
      '1看涨',
      '上冲',
      '上冲队',
      '1上冲',
      '扣1上冲',
      '红',
      '红队',
      '冲',
      '冲锋',
      '1红',
      '1红队',
      '1冲锋',
      '红队冲锋',
      '多',
      '涨',
      '拉升',
      '看涨',
      '抄底',
      'BUY',
      'long',
    ]) {
      expect(parseDanmakuCommand(text), `BUY failed for "${text}"`).toMatchObject({
        type: 'BUY',
        ratio: 1,
      });
    }

    // 2 / 买跌 / 买跌队 / 下压 / 下压队 / 绿队 / 蓝 / 蓝队 / 压 / 压制 + legacy 空 / 跌 / 砸盘 / 看跌 => SHORT
    for (const text of [
      '2',
      '２',
      '买跌',
      '买跌队',
      '2买跌',
      '2 买跌',
      '扣2买跌',
      '2看跌',
      '下压',
      '下压队',
      '2下压',
      '扣2下压',
      '绿队',
      '蓝',
      '蓝队',
      '压',
      '压制',
      '2蓝',
      '2蓝队',
      '2压制',
      '蓝队压制',
      '空',
      '跌',
      '砸盘',
      '看跌',
      'short',
      'bear',
    ]) {
      expect(parseDanmakuCommand(text), `SHORT failed for "${text}"`).toMatchObject({
        type: 'SHORT',
        ratio: 1,
      });
    }

    // 3 / 落袋 / 锁 / 锁分 / 收 / 收分 / 锁定积分 + legacy 撤 / 跑 / 平 / 卖 => CLOSE
    for (const text of [
      '3',
      '３',
      '落袋',
      '3落袋',
      '锁',
      '锁分',
      '收',
      '收分',
      '锁定积分',
      '3锁',
      '3锁分',
      '3收分',
      '撤',
      '跑',
      '平',
      '卖',
      'close',
      'sell',
    ]) {
      expect(parseDanmakuCommand(text), `CLOSE failed for "${text}"`).toMatchObject({
        type: 'CLOSE',
        ratio: 1,
      });
    }

    // Explicit 买涨 / 买跌 single & double-unit combos
    expect(parseDanmakuCommand('买涨')).toMatchObject({ type: 'BUY', units: 1, allIn: false });
    expect(parseDanmakuCommand('1买涨')).toMatchObject({ type: 'BUY', units: 1 });
    expect(parseDanmakuCommand('11买涨')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('扣11买涨')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('全买涨')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('满买涨')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('买涨买涨')).toMatchObject({ type: 'BUY', units: 2, allIn: true });

    expect(parseDanmakuCommand('买跌')).toMatchObject({ type: 'SHORT', units: 1, allIn: false });
    expect(parseDanmakuCommand('2买跌')).toMatchObject({ type: 'SHORT', units: 1 });
    expect(parseDanmakuCommand('22买跌')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('扣22买跌')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('全买跌')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('满买跌')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('买跌买跌')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });

    // Double-unit pure-game combos
    expect(parseDanmakuCommand('11上冲')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('上冲上冲')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('全上冲')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('11红')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('11红队')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('红红')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('22下压')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('下压下压')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('全下压')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('22蓝')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('22压制')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('蓝蓝')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('33落袋')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('3落袋')).toMatchObject({ type: 'CLOSE', units: 1, closeAll: false });
    expect(parseDanmakuCommand('33锁')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('33锁分')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('33收分')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('换队')).toMatchObject({ type: 'FLIP' });
    expect(parseDanmakuCommand('翻红')).toMatchObject({ type: 'FLIP', targetSide: 'LONG' });
    expect(parseDanmakuCommand('翻绿')).toMatchObject({ type: 'FLIP', targetSide: 'SHORT' });
    expect(parseDanmakuCommand('翻蓝')).toMatchObject({ type: 'FLIP', targetSide: 'SHORT' });

    // Cheers remain cheers (冲冲冲 / 冲啊 / 冲顶 must not accidentally become BUY)
    expect(parseDanmakuCommand('冲冲冲')).toMatchObject({ type: 'CHEER', cheerText: '冲冲冲' });
    expect(parseDanmakuCommand('冲啊')).toMatchObject({ type: 'CHEER', cheerText: '冲啊' });
    expect(parseDanmakuCommand('冲顶')).toMatchObject({ type: 'CHEER', cheerText: '冲顶' });
  });

  it('silently tolerates legacy phrases in backend parsing', () => {
    expect(parseDanmakuCommand('买')).toMatchObject({ type: 'BUY', ratio: 1 });
    expect(parseDanmakuCommand('做多80%')).toMatchObject({ type: 'BUY', ratio: 0.8 });
    expect(parseDanmakuCommand('做空')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('平仓')).toMatchObject({ type: 'CLOSE', ratio: 1 });
    expect(parseDanmakuCommand('梭哈！！！')).toMatchObject({
      type: 'BUY',
      ratio: 1,
      allIn: true,
    });
    expect(parseDanmakuCommand('满仓')).toMatchObject({
      type: 'BUY',
      ratio: 1,
      allIn: true,
    });
    expect(parseDanmakuCommand('10倍做多满仓')).toMatchObject({
      type: 'BUY',
      ratio: 1,
      leverage: 10,
      allIn: true,
    });
    expect(parseDanmakuCommand('5倍梭哈空')).toMatchObject({
      type: 'SHORT',
      ratio: 1,
      leverage: 5,
      allIn: true,
    });
    expect(parseDanmakuCommand('反手空')).toMatchObject({
      type: 'FLIP',
      targetSide: 'SHORT',
    });
    expect(parseDanmakuCommand('反手5倍空')).toMatchObject({
      type: 'FLIP',
      targetSide: 'SHORT',
      leverage: 5,
    });
    expect(parseDanmakuCommand('查')).toMatchObject({ type: 'QUERY' });
    expect(parseDanmakuCommand('查分')).toMatchObject({ type: 'QUERY' });
    expect(parseDanmakuCommand('复活')).toMatchObject({ type: 'REVIVE' });
    expect(parseDanmakuCommand('下山')).toMatchObject({ type: 'REVIVE' });
    expect(parseDanmakuCommand('下天台')).toMatchObject({ type: 'REVIVE' });
    expect(parseDanmakuCommand('选1')).toMatchObject({ type: 'VOTE', voteIndex: 0 });
    expect(parseDanmakuCommand('选2')).toMatchObject({ type: 'VOTE', voteIndex: 1 });
    expect(parseDanmakuCommand('选3')).toMatchObject({ type: 'VOTE', voteIndex: 2 });
    expect(parseDanmakuCommand('投A')).toMatchObject({ type: 'VOTE', voteIndex: 0 });
  });

  it('parses compact ratio/direction combos accurately without cross-contamination', () => {
    expect(parseDanmakuCommand('10倍多')).toMatchObject({ type: 'BUY', ratio: 1, leverage: 10 });
    expect(parseDanmakuCommand('5倍空')).toMatchObject({ type: 'SHORT', ratio: 1, leverage: 5 });
    expect(parseDanmakuCommand('半仓空')).toMatchObject({ type: 'SHORT', ratio: 0.5 });
    expect(parseDanmakuCommand('半仓多')).toMatchObject({ type: 'BUY', ratio: 0.5 });
    expect(parseDanmakuCommand('50%空')).toMatchObject({ type: 'SHORT', ratio: 0.5 });
    expect(parseDanmakuCommand('80%多')).toMatchObject({ type: 'BUY', ratio: 0.8 });
    expect(parseDanmakuCommand('加仓空')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('满上空')).toMatchObject({ type: 'SHORT', ratio: 1, allIn: true });
    expect(parseDanmakuCommand('卖空')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('卖一半')).toMatchObject({ type: 'CLOSE', ratio: 0.5 });
    expect(parseDanmakuCommand('50%平')).toMatchObject({ type: 'CLOSE', ratio: 0.5 });
    expect(parseDanmakuCommand('空仓')).toMatchObject({ type: 'CLOSE', ratio: 1 });
    expect(parseDanmakuCommand('5倍')).toMatchObject({ type: 'SET_LEVERAGE', leverage: 5 });
    expect(parseDanmakuCommand('666')).toMatchObject({ type: 'CHEER' });
  });

  it('rejects removed forbidden phrases (借钱/贷款/发财/暴富/牛逼)', () => {
    expect(parseDanmakuCommand('借钱')).toBeNull();
    expect(parseDanmakuCommand('贷款')).toBeNull();
    expect(parseDanmakuCommand('发财')).toBeNull();
    expect(parseDanmakuCommand('暴富')).toBeNull();
    expect(parseDanmakuCommand('牛逼')).toBeNull();
  });

  it('ignores normal unrelated chatter containing command characters', () => {
    expect(parseDanmakuCommand('主播晚上好呀今天吃饭了吗')).toBeNull();
    expect(parseDanmakuCommand('今天没空看盘呀')).toBeNull();
    expect(parseDanmakuCommand('多谢主播讲解')).toBeNull();
    expect(parseDanmakuCommand('低空飞行器起飞了吗')).toBeNull();
    expect(parseDanmakuCommand('多少人在线')).toBeNull();
    expect(parseDanmakuCommand('这波会涨吗')).toBeNull();
    expect(parseDanmakuCommand('别跌了求求了')).toBeNull();
    expect(parseDanmakuCommand('收到谢谢主播')).toBeNull();
    expect(parseDanmakuCommand('水平真高')).toBeNull();
    expect(parseDanmakuCommand('小红你好呀')).toBeNull();
    expect(parseDanmakuCommand('网红打卡地')).toBeNull();
    expect(parseDanmakuCommand('点个红心')).toBeNull();
    expect(parseDanmakuCommand('蓝天白云真好看')).toBeNull();
    expect(parseDanmakuCommand('蓝牙耳机连上了')).toBeNull();
    expect(parseDanmakuCommand('今天压力山大')).toBeNull();
    expect(parseDanmakuCommand('来解压一下')).toBeNull();
    expect(parseDanmakuCommand('解锁新成就')).toBeNull();
    expect(parseDanmakuCommand('门锁忘带了')).toBeNull();
    expect(parseDanmakuCommand('')).toBeNull();
  });

  it('normalizes invisible chars, NFKC full-width, circled digits, and guards non-strings/bombs', () => {
    expect(parseDanmakuCommand('ＢＵＹ')).toMatchObject({ type: 'BUY', ratio: 1 });
    expect(parseDanmakuCommand('ＳＨＯＲＴ')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('ＣＬＯＳＥ')).toMatchObject({ type: 'CLOSE', ratio: 1 });
    expect(parseDanmakuCommand('1\u200b')).toMatchObject({ type: 'BUY', ratio: 1 });
    expect(parseDanmakuCommand('多\u200b')).toMatchObject({ type: 'BUY', ratio: 1 });
    expect(parseDanmakuCommand('2\uFEFF')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('3\u2060\u00AD')).toMatchObject({ type: 'CLOSE', ratio: 1 });
    expect(parseDanmakuCommand('空\u0300\u0301')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('１０ｘ')).toMatchObject({ type: 'SET_LEVERAGE', leverage: 10 });
    expect(parseDanmakuCommand('１０ｘ多')).toMatchObject({
      type: 'BUY',
      ratio: 1,
      leverage: 10,
    });
    expect(parseDanmakuCommand('５０％空')).toMatchObject({ type: 'SHORT', ratio: 0.5 });
    expect(parseDanmakuCommand('①')).toMatchObject({ type: 'BUY', ratio: 1 });
    expect(parseDanmakuCommand('②')).toMatchObject({ type: 'SHORT', ratio: 1 });
    expect(parseDanmakuCommand('③')).toMatchObject({ type: 'CLOSE', ratio: 1 });
    expect(parseDanmakuCommand('深Ｖ')).toMatchObject({ type: 'CHEER', cheerText: '深V' });

    // Non-string inputs must safely return null
    for (const bad of [null, undefined, 123, {}, [], true] as unknown[]) {
      expect(parseDanmakuCommand(bad as string)).toBeNull();
    }

    // 50k-char bomb must return null immediately
    const t0 = performance.now();
    expect(parseDanmakuCommand('1' + 'a'.repeat(50_000))).toBeNull();
    expect(performance.now() - t0).toBeLessThan(5);
  });

  it('parses two-tier digit-count lot sizing (1=500, 11/111+=1000, 2=500, 22/222+=1000, 3=close 500, 33/收=close all)', () => {
    expect(parseDanmakuCommand('1')).toMatchObject({ type: 'BUY', units: 1 });
    expect(parseDanmakuCommand('扣1')).toMatchObject({ type: 'BUY', units: 1 });
    expect(parseDanmakuCommand('扣 1')).toMatchObject({ type: 'BUY', units: 1 });
    expect(parseDanmakuCommand('1多')).toMatchObject({ type: 'BUY', units: 1 });
    expect(parseDanmakuCommand('11')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('1,1')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('扣11')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('11多')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('111')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('１１')).toMatchObject({ type: 'BUY', units: 2, allIn: true });
    expect(parseDanmakuCommand('①①')).toMatchObject({ type: 'BUY', units: 2, allIn: true });

    expect(parseDanmakuCommand('2')).toMatchObject({ type: 'SHORT', units: 1 });
    expect(parseDanmakuCommand('扣2')).toMatchObject({ type: 'SHORT', units: 1 });
    expect(parseDanmakuCommand('2空')).toMatchObject({ type: 'SHORT', units: 1 });
    expect(parseDanmakuCommand('22')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('2 2')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('扣22')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('22空')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('2222')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('２２')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });
    expect(parseDanmakuCommand('②②')).toMatchObject({ type: 'SHORT', units: 2, allIn: true });

    expect(parseDanmakuCommand('3')).toMatchObject({ type: 'CLOSE', units: 1, closeAll: false });
    expect(parseDanmakuCommand('扣3')).toMatchObject({ type: 'CLOSE', units: 1, closeAll: false });
    expect(parseDanmakuCommand('3收')).toMatchObject({ type: 'CLOSE', units: 1, closeAll: false });
    expect(parseDanmakuCommand('33')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('3!3')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('扣33')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('33收')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('333')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('３３')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('③③')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('收')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
    expect(parseDanmakuCommand('落袋')).toMatchObject({ type: 'CLOSE', units: 2, closeAll: true });
  });

  it('exposes the ultra-clean 3-pill stage command strip', () => {
    expect(COMMAND_HELP_ITEMS).toHaveLength(3);
    expect(COMMAND_HELP_ITEMS[0].label).toBe('1 买涨');
    expect(COMMAND_HELP_ITEMS[1].label).toBe('2 买跌');
    expect(COMMAND_HELP_ITEMS[2].label).toBe('3 落袋');
  });

  it('parses natural Chinese score-query phrases including 积分查询/查询积分/查我的积分/查一下积分/多少积分/查询', () => {
    for (const phrase of [
      '积分',
      '积分查询',
      '查询积分',
      '查我的积分',
      '查一下积分',
      '查下积分',
      '查一下分',
      '查下分',
      '查查分',
      '查询',
      '多少分',
      '多少积分',
      '我有多少积分',
      '分数查询',
      '战绩查询',
      '查',
      '查分',
      '查积分',
      '扣查',
      '扣 查',
      '扣积分',
      '扣 积分',
      '扣积分查询',
      '我的积分',
      '看积分',
      '查我的',
      '余额',
      '战绩',
      '扣战绩',
      '扣余额',
    ]) {
      expect(parseDanmakuCommand(phrase), `QUERY failed for "${phrase}"`).toMatchObject({
        type: 'QUERY',
      });
    }

    // Avoid false positives on how-to questions or unrelated counts
    expect(parseDanmakuCommand('怎么查积分')).toBeNull();
    expect(parseDanmakuCommand('多少人在线')).toBeNull();
  });

  it('formatShortViewerId produces crisp deterministic 4-char IDs with distinctness and zero forbidden OCR text', () => {
    expect(formatShortViewerId('host:host_1xcuijb')).toBe('UIJB');
    expect(formatShortViewerId('7318300000000999999')).toBe('9999');
    expect(formatShortViewerId('uid:dy_sec:bot:bot_weak:abc9876')).toBe('9876');
    expect(formatShortViewerId('')).toBe('0000');
    expect(formatShortViewerId('   ')).toBe('0000');
    expect(formatShortViewerId(null)).toBe('0000');
    expect(formatShortViewerId(undefined)).toBe('0000');

    // Short / non-ASCII / tricky IDs stay strictly 4 uppercase alphanumeric chars, deterministic & distinct
    const samples = [
      'a',
      'b',
      'u1',
      'u2',
      'host:ab',
      'host:cd',
      '中文用户甲',
      '中文用户乙',
      'uid:abc_100x',
      'uid:xyz_btc1',
      'uid:foo_eth9',
      'uid:bar_usdt',
      'uid:baz_okx2',
      'uid:qux_rmb5',
      'uid:ma10',
      '7318300000000600519',
      'host:host_1xcuijb',
      '7318300000000999999',
    ];
    const seen = new Set<string>();
    for (const rawId of samples) {
      const shortId = formatShortViewerId(rawId);
      expect(shortId, `length for "${rawId}"`).toMatch(/^[A-Z0-9]{4}$/);
      expect(formatShortViewerId(rawId), `determinism for "${rawId}"`).toBe(shortId);
      expect(containsForbiddenStageText(shortId), `safe token for "${rawId}" -> ${shortId}`).toBe(
        false
      );
      expect(containsForbiddenStageText(`📊#${shortId}`)).toBe(false);
      expect(containsForbiddenStageText(`[ID:${shortId}]`)).toBe(false);
      seen.add(shortId);
    }
    expect(seen.size).toBe(samples.length);
  });
});
