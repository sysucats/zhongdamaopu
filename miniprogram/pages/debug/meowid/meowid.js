import api from "../../../utils/cloudApi";
import { checkAuth } from "../../../utils/user";
import { getGlobalSettings } from "../../../utils/page";
import { getRecognizeMode } from "../../../utils/recognize";

// 与云函数 functionsCloud/unionOp/meowid.js#loadConfig 的默认值保持一致
const DEFAULT_BASE_URL = 'https://platform.meowid.net';

// 客户端侧 invoke 超时（165s，支付宝云云函数上限 180s）：云端可能仍在执行，不能当成失败直接重试
const CALL_TIMEOUT_MSG = '请求云函数超时（超过 165 秒）。云端可能仍在继续执行，请稍后点「刷新状态」查看结果。';
const TIMEOUT_CODES = ['FunctionTimeout', 'timeout', 'ETIMEDOUT'];

function describeCallError(error) {
  if (TIMEOUT_CODES.includes((error && error.code) || '')) return CALL_TIMEOUT_MSG;
  const detail = error && error.message ? '（' + error.message + '）' : '';
  return '网络或服务异常，请检查云函数日志。' + detail;
}

// 进度条百分比：分母缺失或为 0 时按 0 处理，避免出现 NaN 宽度
function percent(done, total) {
  const d = Number(done) || 0;
  const t = Number(total) || 0;
  return t > 0 ? Math.max(0, Math.min(100, Math.round(d / t * 100))) : 0;
}

Page({
  data: {
    auth: false, isManager: false, loading: false, checking: false, syncing: false, syncMode: 'all',
    modeLabels: ['关闭识猫', '独立部署识猫函数', 'MeowID'],
    modes: ['off', 'custom', 'meowid'], modeIndex: 0,
    pageCfg: { mode: 'off', secretKey: '' },
    cfgProjectId: '', cfgApiKey: '', cfgBaseUrl: DEFAULT_BASE_URL, cfgTopK: 5, cfgEnrollImages: 5,
    baseUrlDirty: false, cfgStatus: null, syncStatus: null, savedImageLimit: null, syncLimitDirty: false, result: '',
    verifying: false, cancelling: false, opProgress: { active: false, percent: 0, label: '' },
  },

  async onShow() {
    this.stopSync = false;
    const isManager = await checkAuth(this, 99);
    this.setData({ isManager });
    if (!isManager) return;
    await this.loadPageCfg();
    if (this.data.pageCfg.mode === 'meowid') await this.call('syncStatus');
  },

  onHide() { this.stopSync = true; },
  onUnload() { this.stopSync = true; },

  async loadPageCfg() {
    const settings = await getGlobalSettings(null, { nocache: true }) || {};
    const record = settings.recognize || {};
    const mode = getRecognizeMode(record);
    this.setData({ pageCfg: { mode, secretKey: record.secretKey || '' }, modeIndex: this.data.modes.indexOf(mode) });
  },

  onModeChange(event) {
    if (this.data.syncing) return;
    const index = Number(event.detail.value);
    if (!this.data.modes[index]) return;
    this.setData({ modeIndex: index, 'pageCfg.mode': this.data.modes[index], result: '' });
  },

  pageCfgInput(event) { this.setData({ 'pageCfg.secretKey': event.detail.value }); },

  onCopyGuide() {
    wx.setClipboardData({
      data: 'https://meowid.net/zh-cn/developers/zhongdamaopu',
      success: () => wx.showModal({
        title: '文档链接已复制',
        content: '请在浏览器中粘贴打开 MeowID 接入文档。',
        showCancel: false,
      }),
      fail: () => wx.showToast({ icon: 'none', title: '复制失败，请重试' }),
    });
  },

  async onSavePageCfg() {
    let settings;
    try { settings = await getGlobalSettings(null, { nocache: true }) || {}; }
    catch (error) { wx.showToast({ icon: 'none', title: '读取设置失败，未保存，请重试' }); return; }
    const recognize = Object.assign({}, settings.recognize || {}, {
      mode: this.data.pageCfg.mode, showRecognizeBtn: this.data.pageCfg.mode !== 'off',
      secretKey: String(this.data.pageCfg.secretKey || '').trim(),
    });
    try {
      const result = await api.curdOp({ operation: 'update', collection: 'setting', item_id: 'pages', data: { recognize } });
      if (!result || !result.ok) throw new Error('保存失败');
      wx.showToast({ title: '已保存', icon: 'success' });
      await this.loadPageCfg();
    } catch (error) { wx.showToast({ icon: 'none', title: '保存失败，请重试' }); }
  },

  onInput(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [field]: event.detail.value,
      ...(field === 'cfgEnrollImages' ? { syncLimitDirty: true } : {}),
      ...(field === 'cfgBaseUrl' ? { baseUrlDirty: true } : {}) });
  },

  async call(action, extra = {}, options = {}) {
    // 长流程的循环调用要绕开 loading 互斥：那道锁是给页面按钮防连点用的，
    // 循环里上一步的 finally 还没把 data 同步回来时，会被误判成"忙"直接返回 undefined。
    if ((!options.force && this.data.loading) || !this.data.isManager) {
      console.warn('[meowid] 调用被本地互斥拦截', action, 'loading=', this.data.loading, 'isManager=', this.data.isManager);
      return;
    }
    this.setData({ loading: true });
    try {
      const result = await api.meowid({ action, ...extra });
      this.setData({ result: result && (result.ok || result.code === 'timeout') ? '' : (result && result.msg) || '操作失败' });
      if (result && result.config) {
        this.setData({ cfgStatus: result.config, cfgTopK: result.config.topK || 5,
          ...(result.config.baseUrl && !this.data.baseUrlDirty ? { cfgBaseUrl: result.config.baseUrl } : {}) });
      }
      const limit = Number(result && ((result.sync && result.sync.imageLimit) || result.imageLimit ||
        (result.config && result.config.enrollImagesPerCat)));
      if (Number.isSafeInteger(limit) && limit >= 5) {
        this.setData({ savedImageLimit: limit, ...(!this.data.syncLimitDirty ? { cfgEnrollImages: limit } : {}) });
      } else if (result && result.config) this.setData({ savedImageLimit: null });
      if (result && result.sync) {
        const s = result.sync;
        const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
        // 多猫已跳过（cancelled）从剩余与进度分母里扣除：不算失败、也不算已上传，进度条仍能走到 100%
        const skipped = num(s.skipped);
        this.setData({ syncStatus: {
          ...s,
          bound: num(s.bound), accepted: num(s.accepted), skipped,
          remainingCats: Math.max(0, num(s.cats) - num(s.bound)),
          remainingPhotos: Math.max(0, num(s.total) - num(s.accepted) - skipped),
          catPercent: percent(s.bound, s.cats),
          photoPercent: percent(s.accepted, Math.max(0, num(s.total) - skipped)),
        } });
      }
      // 检查连接：面向普通管理员只给简洁结论——正常=「连接正常」，失败=一句话可操作提示。
      // GET /cats 结构探测（hasLocalId 等）仅写入控制台供开发核对，不在界面展示字段/报错码。
      if (result && result.meowid) {
        const m = result.meowid;
        if (!m.reachable) {
          this.setData({ result: m.hint || '连接失败，请检查配置后重试' });
        } else {
          this.setData({ result: '连接正常' });
        }
        if (m.probe) console.log('[meowid] cats 结构探测:', m.probe);
      }
      // 云端 unionOp 版本落后（路由层不认识 meowid）时给出明确处置方式，只弹一次
      if (result && result.code === 'function_outdated' && !this.outdatedNotified) {
        this.outdatedNotified = true;
        wx.showModal({ title: '需要更新云函数', showCancel: false,
          content: '线上 unionOp 还未包含 meowid 动作。请部署 functionsCloud/unionOp 的最新代码，然后重新进入此页。' });
      }
      return result;
    } catch (error) {
      const code = (error && error.code) || 'invoke_error';
      console.error('[meowid]', action, code, error);
      this.setData({ result: describeCallError(error) });
      if (TIMEOUT_CODES.includes(code)) wx.showToast({ icon: 'none', title: '请求云函数超时', duration: 2500 });
      return { ok: false, code };
    } finally { this.setData({ loading: false }); }
  },

  async onSaveConfig() {
    const data = { MEOWID_TOP_K: Math.max(1, Math.min(100, parseInt(this.data.cfgTopK, 10) || 5)) };
    if (this.data.cfgProjectId.trim()) data.MEOWID_PROJECT_ID = this.data.cfgProjectId.trim();
    if (this.data.cfgApiKey.trim()) data.MEOWID_API_KEY = this.data.cfgApiKey.trim();
    if (this.data.cfgBaseUrl.trim()) data.MEOWID_BASE_URL = this.data.cfgBaseUrl.trim();
    const result = await this.call('saveConfig', { data });
    this.setData({ cfgApiKey: '' });
    if (result && result.ok) {
      wx.showToast({ title: '已保存' });
      this.setData({ baseUrlDirty: false });
      await this.call('syncStatus');
    }
  },

  async onSaveSyncConfig() {
    if (this.data.loading || this.data.syncing) return;
    const limit = Number(this.data.cfgEnrollImages);
    if (!Number.isSafeInteger(limit) || limit < 5) {
      wx.showToast({ icon: 'none', title: '每猫图片上限请填写至少 5 的整数' });
      return;
    }
    const result = await this.call('saveConfig', { data: { MEOWID_ENROLL_IMAGES_PER_CAT: limit } });
    if (!result || !result.ok) return;
    const refreshed = await this.call('syncStatus');
    if (!refreshed || !refreshed.ok) {
      wx.showToast({ icon: 'none', title: '未能读取保存结果，请重试' });
      return;
    }
    if (this.data.savedImageLimit === limit) {
      this.setData({ syncLimitDirty: false });
      wx.showToast({ title: '同步上限已保存', icon: 'success' });
    } else this.setData({ result: this.data.savedImageLimit === null
      ? '云函数未返回同步上限，请部署最新版 unionOp 后重新保存。'
      : '云端上限与输入值不一致，请重新保存。' });
  },

  async onCheckConnection() {
    if (this.data.loading || this.data.syncing) return;
    // 配置缺失时云端 ping 分支不执行、界面会静默无反应，这里提前拦截给提示。
    // 用 cfgStatus（云端实际配置）而非输入框判断：输入框留空表示保留当前值。
    const cfg = this.data.cfgStatus;
    if (cfg && (!cfg.projectIdSet || !cfg.apiKeySet)) {
      this.setData({ result: '请先填写项目编号和接口密钥并保存，再检查连接。' });
      return;
    }
    this.setData({ checking: true });
    try {
      return await this.call('syncStatus', { ping: true });
    } finally {
      this.setData({ checking: false });
    }
  },

  onStatus() { return this.call('status'); },

  // 待核对照片「先查后传」（2026-12-15）
  // 平台没有幂等去重，重传前先向平台核对：能在任务列表 / 猫咪图片列表里对上的直接回填结果、绝不重传；
  // 确认平台没有的才重新排进上传队列。
  onVerifyUncertain() {
    if (this.data.loading || this.data.syncing || this.data.verifying || this.data.cancelling) return;
    const total = (this.data.syncStatus && this.data.syncStatus.uncertain) || 0;
    wx.showModal({
      title: '核实上传结果',
      content: '有 ' + total + ' 张照片上传时网络中断，不确定有没有传到喵ID平台。点确认后联网核实：'
        + '已经传成功的就登记好、不会重复上传；确认没传上的才重新排队补传。确认继续？',
      success: async response => {
        if (!response.confirm) return;
        this.stopSync = false;
        this.setData({ verifying: true, opProgress: { active: true, percent: 0, label: '正在查询上传记录…' } });
        try {
          let backfilled = 0;
          let requeued = 0;
          let held = 0;
          let failed = '';
          // ① 带内容绑定文件名的：分段扫平台任务列表（每段最多 4 页，单次太久网关会 502）
          let offset = 0;
          let tasksTimedOut = false;
          for (let i = 0; !failed && !this.stopSync && i < 40; i++) {
            const r = await this.call('verifyUncertainByTasks', { offset }, { force: true });
            if (!r) { failed = '核实中断，请重试'; break; }
            if (!r.ok) { failed = r.msg || '核实失败'; break; }
            backfilled += Number(r.backfilled) || 0;
            requeued += Number(r.requeued) || 0;
            // 某一页平台请求超时：请求超时不代表任务失败，已扫到的已回填、未扫到的保留待核对，
            // 不把整轮判失败，接着跑第二阶段「按猫对账」；下次点核对会从本页 offset 续跑。
            if (r.pageTimeout) { tasksTimedOut = true; break; }
            const next = Number(r.offset) || 0;
            if (!r.complete && next <= offset) { failed = '平台任务列表没有推进，请稍后重试'; break; }
            offset = next;
            const scanned = Number(r.scanned) || 0;
            this.setData({ result: '正在查询上传记录…已查 ' + scanned + ' 条',
              opProgress: { active: true, percent: Math.min(90, 5 + scanned / 30),
                label: '正在查询上传记录…已查 ' + scanned + ' 条（登记 ' + backfilled + ' 张）' } });
            if (r.complete) break;
          }
          // ② 老记录没有文件名的：按猫对账（cursor 分页，最多 60 轮）
          let cursor = '';
          for (let i = 0; !failed && !this.stopSync && i < 60; i++) {
            const r = await this.call('verifyUncertainByCats', { cursor }, { force: true });
            if (!r) { failed = '核实中断，请重试'; break; }
            if (!r.ok) { failed = r.msg || '核实失败'; break; }
            requeued += Number(r.requeued) || 0;
            held += Number(r.held) || 0;
            cursor = r.cursor || '';
            this.setData({ result: '正在逐只核实照片…已重排 ' + requeued + ' 张',
              opProgress: { active: true, percent: 90 + Math.min(9, i + 1),
                label: '正在逐只核实照片…已查 ' + (Number(r.checked) || 0) + ' 只猫' } });
            if (r.done) break;
          }
          if (this.stopSync) failed = '已停止核实';
          await this.call('syncStatus');
          const head = tasksTimedOut
            ? '核实结束（查询上传记录时网络超时，已登记查到的部分；没查到的照片仍待核实，下次点核实会从断点续跑）：'
            : '核实完成：';
          this.setData({ result: failed || (head + '已登记上传成功 ' + backfilled + ' 张，重新排队补传 ' + requeued + ' 张'
            + (held > 0 ? '，仍待核实 ' + held + ' 张（记录没查完或平台上有未知图片，需人工确认）' : '')
            + '。重新排队的照片要真正补传需再点「全量 / 增量同步」，该模式也会把「按上限暂缓」的照片一起传，按 MeowID 额度计费，请留意。') });
        } finally {
          this.setData({ verifying: false, opProgress: { active: false, percent: 0, label: '' } });
        }
      },
    });
  },

  // 停止并退出：核对和同步都是长流程，允许中途叫停（当前云函数调用跑完才停，不会留下半张照片）
  onStopSync() {
    if (!this.data.syncing && !this.data.verifying && !this.data.cancelling) return;
    this.stopSync = true;
    this.setData({ result: '已请求停止，当前批次结束后退出…' });
    wx.navigateBack({ delta: 1, fail: () => wx.showToast({ icon: 'none', title: '已停止，请稍候' }) });
  },

  // 放弃平台侧「多猫待人工确认」的注册任务（2026-12-15）
  onCancelWaitingUser() {
    if (this.data.loading || this.data.syncing || this.data.verifying || this.data.cancelling) return;
    const total = (this.data.syncStatus && this.data.syncStatus.waiting) || 0;
    wx.showModal({
      title: '放弃多猫待确认',
      content: '一张照片里有多只猫时，平台会停在「待人工确认」不自动入库。这里直接调平台取消并标记为已放弃（当前 '
        + total + ' 张），这些照片不再尝试注册。确认继续？',
      success: async response => {
        if (!response.confirm) return;
        this.stopSync = false;
        this.setData({ cancelling: true, opProgress: { active: true, percent: 0, label: '正在放弃多猫待确认…' } });
        try {
          let cancelled = 0;
          let skipped = 0;
          let failedCount = 0;
          let failMsg = '';
          let remaining = total;
          let failed = '';
          for (let i = 0; !failed && !this.stopSync && i < 40; i++) {
            const r = await this.call('cancelWaitingUser', {}, { force: true });
            if (!r) { failed = '取消中断，请重试'; break; }
            if (!r.ok) { failed = r.msg || '取消失败'; break; }
            const done = Number(r.cancelled) || 0;
            const skip = Number(r.skipped) || 0;
            const fail = Number(r.failed) || 0;
            cancelled += done;
            skipped += skip;
            failedCount += fail;
            if (r.msg) failMsg = r.msg;
            remaining = Number(r.remaining) || 0;
            this.setData({ result: '正在放弃多猫待确认…已取消 ' + cancelled + ' 张',
              opProgress: { active: true,
                percent: total > 0 ? Math.min(99, Math.round((cancelled + skipped) / total * 100)) : 99,
                label: '正在放弃多猫待确认…已取消 ' + cancelled + ' 张' } });
            if (!remaining) break;
            if (!done && !skip && !fail) break; // 没有任何进展就停手，避免空转
          }
          if (this.stopSync) failed = '已停止放弃多猫待确认';
          const failHint = failedCount ? '；' + failedCount + ' 张平台取消失败（' + (failMsg || '网络或接口异常') + '），可稍后再点一次' : '';
          await this.call('syncStatus');
          this.setData({ result: failed || (remaining
            ? '已取消 ' + cancelled + ' 张，还有 ' + remaining + ' 张未处理' + failHint + '。'
            : '已放弃 ' + cancelled + ' 张多猫待确认' + (skipped ? '（' + skipped + ' 张状态已变化，已跳过）' : '') + failHint + '。') });
        } finally {
          this.setData({ cancelling: false, opProgress: { active: false, percent: 0, label: '' } });
        }
      },
    });
  },

  onSyncAll() { return this.startSync(false); },

  onSyncLimited() { return this.startSync(true); },

  async startSync(limited) {
    if (this.data.syncing || this.data.loading || this.data.verifying || this.data.cancelling) return;
    this.stopSync = false;
    if (limited && this.data.syncLimitDirty) {
      wx.showToast({ icon: 'none', title: '请先保存同步上限' });
      return;
    }
    let savedLimit = this.data.savedImageLimit;
    if (limited && (!Number.isSafeInteger(savedLimit) || savedLimit < 5)) {
      const refreshed = await this.call('syncStatus');
      if (!refreshed || !refreshed.ok) {
        wx.showToast({ icon: 'none', title: '读取同步上限失败，请重试' });
        return;
      }
      savedLimit = this.data.savedImageLimit;
      if (!Number.isSafeInteger(savedLimit) || savedLimit < 5) {
        wx.showModal({ title: '需要更新云函数',
          content: '当前 unionOp 未返回每猫图片上限，无法按上限同步。请部署 functionsCloud/unionOp 的最新代码，然后重新进入此页并保存同步上限。',
          showCancel: false });
        return;
      }
    }
    wx.showModal({
      title: limited ? '按上限同步' : '全量 / 增量同步',
      content: (limited ? '每猫累计最多上传 ' + savedLimit + ' 张（已保存设置）。' : '同步全部猫咪档案和审核通过的照片，不限制每猫数量；之前因上限暂缓的照片也会补传。') +
        '已受理、有任务编号和结果待核实的照片不重传。注册会产生第三方用量，请勿清空原同步记录。',
      success: async response => {
        if (!response.confirm || this.data.syncing || this.data.loading) return;
        this.stopSync = false;
        const syncMode = limited ? 'limited' : 'all';
        this.setData({ syncing: true, syncMode, result: '正在开始同步…' });
        let uploaded = 0;
        let batches = 0;
        let idle = 0;
        try {
          // 只读统计，不做任务刷新：任务刷新可能占用几十秒，放在循环里会把首屏时间全吃掉
          await this.call('syncStatus');
          let action = 'syncAll';
          while (!this.stopSync) {
            const result = await this.call(action, { syncMode }, { force: true });
            if (!result) break;
            if (!result.ok) {
              // 超时说明云端这批还没跑完（批次租约约 190 秒），提示用户等一会再继续，而不是静默中断
              if (TIMEOUT_CODES.includes(result.code)) {
                this.setData({ result: '云端这一批还没跑完就被判超时，请等约 1 分钟后再点一次继续（已受理的照片不会重传）。' });
              }
              break;
            }
            if (result.busy) {
              this.setData({ result: '另一批同步正在执行，请稍后点击继续。' });
              break;
            }
            batches++;
            const done = Number(result.processed) || 0;
            uploaded += done;
            const moved = done > 0 || Number(result.progress) > 0;
            idle = moved ? 0 : idle + 1;
            this.setData({ result: '已上传 ' + uploaded + ' 张 · 第 ' + batches + ' 批' +
              (result.phase === 'cats' ? ' · 正在核对猫咪档案' : '') });
            if (!result.more) {
              this.setData({ result: '本批上传结束，正在核对注册结果…' });
              await this.call('status');
              const progress = this.data.syncStatus;
              this.setData({ result: progress && (progress.remainingCats || progress.remainingPhotos)
                ? (limited ? '本轮按上限同步已结束；超出上限的照片可提高上限后补传，或选择全量 / 增量同步。' : '本轮同步已结束。') +
                  '仍有未同步记录，请查看剩余数量、失败及待核实提示。'
                : '本轮上传已结束，可点击刷新状态查看注册结果。' });
              break;
            }
            // 只在上传阶段做空转保护：猫咪阶段本来就可能整批跳过（已同步的猫不写库）
            if (result.phase === 'photos' && idle >= 3) {
              this.setData({ result: '连续几批都没有可上传的照片，已停止。请刷新状态查看失败与待核实的记录。' });
              break;
            }
            if (batches % 5 === 0 && !this.stopSync) await this.call('syncStatus');
            action = 'syncNext';
          }
        } finally { this.setData({ syncing: false }); }
      },
    });
  },
});
