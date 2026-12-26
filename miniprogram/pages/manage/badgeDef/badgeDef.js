import { checkAuth } from "../../../utils/user";
import { signCosUrl } from "../../../utils/common";
import { levelOrderMap, roundRate } from "../../../utils/badge";
import { clearAchievementCache, describeRule } from "../../../utils/achievement";
import { generateUUID } from "../../../utils/utils";
import { watchGeneration, stopGenerationWatch } from "./generationProgress";
import { setUnsaved } from "../../../utils/popup";
import api from "../../../utils/cloudApi";
const app = getApp();

// 把云函数返回的实际概率取到一位小数，并保证合计正好 100（最大余数法）
function roundRates(probs, levels) {
  // 先换成整数（单位 0.01%），避免浮点误差
  const tenths = probs.map(p => {
    const hundredths = Math.round(p.rate * 100);
    return { level: p.level, remainder: hundredths % 10, value: Math.floor(hundredths / 10) };
  });
  let rest = 1000 - tenths.reduce((acc, item) => acc + item.value, 0);
  [...tenths].sort((a, b) => b.remainder - a.remainder).forEach(item => {
    if (rest > 0) { item.value++; rest--; }
  });
  const rates = Object.fromEntries(levels.map(level => [level, 0]));
  for (const item of tenths) rates[item.level] = item.value / 10;
  return rates;
}

Page({

  /**
   * 页面的初始数据
   */
  data: {
    activeTab: 'cat',
    thicknessTicks: Array.from({ length: 11 }, (_, index) => index * 2),
    thicknessMm: .6,
    previewBadge: null,
    savedThicknessMm: .6,
    savingDisplaySettings: false,
    materials: [],
    userSeries: [],
    catalogError: '',
    catGroups: [],
    catLoading: false,
    catError: '',
    badgeDefs: [],
    pendingBadges: [],
    allBadges: [],
    draftCount: 0,
    preparing: false,
    activating: false,
    generation: null,
    prepareSummary: '',
    prepareIndex: 0,
    prepareCount: 1,
    weightRows: [],
    weightHint: '',
    weightError: '',
    weightsDirty: false,
    savingWeights: false,
    dirty: false,
  },

  jsData: {
    weightLevels: [],   // 全部等级，顺序同云函数
    presentLevels: [],  // 已有徽章的等级
    rateInputs: {},     // 输入框里的百分比（字符串）
    rateValues: {},     // 按当前输入算出的各等级百分比（含自动补齐）
    savedRates: {},     // 当前生效的百分比
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad() {
    await checkAuth(this, 2);
    if (this.data.auth) {
      this.setData({ canEdit: true });
      await this.loadBadgeDefs();
    }
  },

  async onShow() {
    if (!this.data.auth) return;
    if (this.data.activeTab === 'cat') await this.loadBadgeDefs();
    else await this.loadUserCatalog();
  },

  onUnload() { stopGenerationWatch(this); },

  switchTab(e) {
    const activeTab = e.currentTarget.dataset.tab;
    if (activeTab === this.data.activeTab) return;
    this.setData({ activeTab });
    if (activeTab === 'cat') this.loadBadgeDefs();
    else this.loadUserCatalog();
  },

  async loadUserCatalog() {
    try {
      const response = await app.cloud.function.invoke('unionOp', {
        unionAction: 'manageAchievementCatalog', action: 'list',
      });
      const result = response.result;
      if (!result?.ok) throw new Error(result?.error || '读取失败');
      const metrics = result.metrics || {};
      const sign = url => /^https:\/\//.test(url || '') ? signCosUrl(url) : url;
      const materials = await Promise.all((result.materials || []).map(async item => ({
        ...item, preview: item.image ? await sign(item.image) : '',
      })));
      const materialName = Object.fromEntries(materials.map(item => [item.key, item.name]));
      const badges = await Promise.all((result.badges || []).map(async badge => ({
        ...badge,
        preview: badge.frontImage ? await sign(badge.frontImage) : '',
        assetStatusText: badge.generation?.status === 'running'
          ? `${badge.generation.label} ${badge.generation.step}/${badge.generation.total}`
          : badge.generation?.status === 'failed' ? '素材更新失败'
          : (badge.needsAssets || !badge.backImage || !badge.model3dUrl) ? '素材待更新' : '背面及 3D 已就绪',
        // 带条件的规则显示完整说明，普通累计规则只显示门槛
        thresholdText: badge.rule?.window || badge.rule?.agg || badge.rule?.filter
          ? describeRule(badge.rule, metrics)
          : `${badge.rule?.count || 0}${metrics[badge.rule?.metric]?.unit || ''}`,
        statusText: `${{ active: '上线', test: '测试' }[badge.status] || '草稿'} · ${materialName[badge.materialKey] || '无材质'}`,
        needsUpload: !/^https:\/\//.test(badge.frontImage || ''),
      })));
      badges.sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.key.localeCompare(b.key));
      const seriesNames = [...new Set(badges.map(item => item.series))];
      const preview = badges.find(badge => badge.frontImage && badge.backImage && badge.model3dUrl && !badge.needsAssets && badge.generation?.status !== 'failed');
      const previewBadge = preview ? {
        ...preview,
        engravingModels: badges.filter(badge => badge.series === preview.series && badge.rule?.metric === preview.rule?.metric)
          .map(badge => badge.model3dUrl).filter(Boolean),
      } : null;
      this.setData({
        materials,
        previewBadge,
        // 没保存的厚度不被重新加载盖掉
        ...(this.data.thicknessMm === this.data.savedThicknessMm && { thicknessMm: result.displaySettings?.thicknessMm ?? .6 }),
        savedThicknessMm: result.displaySettings?.thicknessMm ?? .6,
        pendingBadges: badges.filter(badge => badge.needsAssets || !badge.model3dUrl || !badge.backImage || !badge.serialReady).map(badge => ({ key: badge.key, name: badge.name })),
        allBadges: badges.map(badge => ({ key: badge.key, name: badge.name, status: badge.status })),
        draftCount: badges.filter(badge => badge.status === 'draft').length,
        userSeries: seriesNames.map(name => {
          const items = badges.filter(item => item.series === name);
          const metricKeys = [...new Set([...Object.keys(metrics), ...items.map(item => item.rule?.metric)])];
          return {
            name,
            count: items.length,
            groups: metricKeys.map(metric => ({
              metric,
              name: metrics[metric]?.name || metrics[metric]?.label || metric,
              items: items.filter(item => item.rule?.metric === metric)
                .sort((a, b) => a.rule.count - b.rule.count || (a.sort || 0) - (b.sort || 0)),
            })).filter(group => group.items.length),
          };
        }),
        catalogError: '',
      });
    } catch (error) {
      this.setData({ catalogError: error.message || '用户徽章目录读取失败' });
    }
  },

  // 抽取概率、立体厚度任一没保存，离开前都问一句
  syncDirty() {
    setUnsaved(this, this.data.weightsDirty || this.data.thicknessMm !== this.data.savedThicknessMm);
  },

  onThicknessChange(e) {
    if (this.data.savingDisplaySettings) return;
    const value = Number(e.detail.value);
    if (!Number.isFinite(value)) return;
    this.setData({ thicknessMm: Math.max(0, Math.min(20, Math.round(value))) / 10 });
    this.syncDirty();
  },

  stepThickness(e) {
    if (this.data.savingDisplaySettings) return;
    const next = Math.round((this.data.thicknessMm + Number(e.currentTarget.dataset.delta)) * 10);
    this.setData({ thicknessMm: Math.max(0, Math.min(20, next)) / 10 });
    this.syncDirty();
  },

  async saveDisplaySettings() {
    if (this.data.savingDisplaySettings) return;
    this.setData({ savingDisplaySettings: true });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', {
        unionAction: 'manageAchievementCatalog', action: 'saveDisplaySettings', data: { thicknessMm: this.data.thicknessMm },
      });
      if (!result?.ok) throw new Error(result?.error || '保存失败');
      this.setData({ savedThicknessMm: result.displaySettings.thicknessMm });
      this.syncDirty();
      clearAchievementCache();
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败', icon: 'none' });
    } finally { this.setData({ savingDisplaySettings: false }); }
  },

  // 全量刷新：逐枚重算背面图、3D 轮廓并整理历史编号，已有素材也一并重算
  async refreshBadges() {
    if (this.data.preparing || this.data.activating) return;
    const badges = this.data.allBadges;
    if (!badges.length) {
      wx.showToast({ title: '暂无可更新的徽章', icon: 'none' });
      return;
    }
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '重新生成素材',
      content: `将重新生成 ${badges.length} 枚徽章的背面图、3D 轮廓，并补齐缺失的历史编号，过程中请保持页面打开。`,
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;
    this.setData({ preparing: true, catalogError: '', prepareSummary: '', prepareIndex: 0, prepareCount: badges.length, generation: { label: '开始生成' } });
    const failed = [];
    try {
      for (let index = 0; index < badges.length; index++) {
        this.setData({ prepareSummary: `第 ${index + 1}/${badges.length} 枚 · ${badges[index].name}`, prepareIndex: index, generation: { label: '开始生成' } });
        const generationId = generateUUID();
        watchGeneration(this, badges[index].key, generationId);
        try {
          let pending;
          do {
            const { result } = await app.cloud.function.invoke('unionOp', {
              unionAction: 'manageAchievementCatalog', action: 'prepareBadge', data: { key: badges[index].key, generationId, force: true },
            });
            if (!result?.ok) throw new Error(result?.error || '生成失败');
            pending = result.pending;
            if (pending) this.setData({ generation: { label: '素材已就绪，正在整理历史编号', status: 'complete' } });
          } while (pending);
        } catch (error) {
          failed.push(`${badges[index].name}：${error.message || '生成失败'}`);
        } finally { stopGenerationWatch(this); }
      }
      clearAchievementCache();
    } finally {
      this.setData({ preparing: false, generation: null, prepareSummary: '' });
      await this.loadUserCatalog();
    }
    if (failed.length) {
      this.setData({ catalogError: `${failed.length} 枚未完成：${failed.slice(0, 3).join('；')}${failed.length > 3 ? ' 等' : ''}` });
      wx.showToast({ title: `${badges.length - failed.length} 枚已生成，${failed.length} 枚失败`, icon: 'none' });
    } else {
      wx.showToast({ title: '素材已生成', icon: 'success' });
    }
    await this.reviewOrphanAssets();
  },

  // 生成完扫一遍 COS：列出没有任何徽章引用的旧素材，管理员确认后再删
  async reviewOrphanAssets() {
    const call = async (action, data) => {
      const { result } = await app.cloud.function.invoke('unionOp', { unionAction: 'manageAchievementCatalog', action, data });
      if (!result?.ok) throw new Error(result?.error || '操作失败');
      return result;
    };
    try {
      const { orphans, totalSize } = await call('scanOrphanAssets');
      if (!orphans.length) return;
      const names = orphans.slice(0, 5).map(item => item.key.split('/').pop());
      const size = totalSize >= 1024 * 1024 ? `${(totalSize / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(totalSize / 1024)} KB`;
      const confirmed = await new Promise(resolve => wx.showModal({
        title: `发现 ${orphans.length} 个旧素材`,
        content: `没有任何徽章在用，共 ${size}：\n${names.join('\n')}${orphans.length > 5 ? `\n…等 ${orphans.length} 个` : ''}\n\n清除后不可恢复。`,
        confirmText: '清除',
        success: res => resolve(res.confirm),
        fail: () => resolve(false),
      }));
      if (!confirmed) return;
      wx.showLoading({ title: '清除中', mask: true });
      const { deleted } = await call('deleteOrphanAssets', { keys: orphans.map(item => item.key) });
      wx.hideLoading();
      wx.showToast({ title: `已清除 ${deleted} 个`, icon: 'success' });
    } catch (error) {
      wx.hideLoading();
      console.warn('清理旧素材失败', error);
      wx.showToast({ title: error.message || '清理旧素材失败', icon: 'none' });
    }
  },

  // 全部上线：校验素材与编号后批量切 active，不齐的列出原因
  async activateAllBadges() {
    if (this.data.preparing || this.data.activating || !this.data.draftCount) return;
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '全部上线',
      content: `将把 ${this.data.draftCount} 枚草稿徽章切为上线。素材或编号未就绪的会被拦下，上线后达成条件锁定不可修改。`,
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;
    this.setData({ activating: true, catalogError: '' });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', {
        unionAction: 'manageAchievementCatalog', action: 'activateAll',
      });
      if (!result?.ok) throw new Error(result?.error || '上线失败');
      clearAchievementCache();
      await this.loadUserCatalog();
      const blocked = result.blocked || [];
      if (blocked.length) {
        const detail = blocked.slice(0, 6).map(item => `${item.name}：${item.reason}`).join('\n');
        await new Promise(resolve => wx.showModal({
          title: `已上线 ${result.activated.length} 枚`,
          content: `${blocked.length} 枚未满足条件：\n${detail}${blocked.length > 6 ? `\n…等 ${blocked.length} 枚` : ''}\n\n请先重新生成素材再重试。`,
          showCancel: false,
          complete: resolve,
        }));
      } else {
        wx.showToast({ title: `已上线 ${result.activated.length} 枚`, icon: 'success' });
      }
    } catch (error) {
      wx.showToast({ title: error.message || '上线失败', icon: 'none' });
      this.setData({ catalogError: error.message || '上线失败' });
    } finally { this.setData({ activating: false }); }
  },

  editMaterial(e) {
    const key = e.currentTarget.dataset.key || '';
    wx.navigateTo({ url: `/pages/manage/badgeDef/achievementEditor/achievementEditor?mode=material&key=${key}` });
  },

  addUserAchievement() {
    wx.navigateTo({ url: '/pages/manage/badgeDef/achievementEditor/achievementEditor?mode=badge' });
  },

  editUserBadge(e) {
    const key = e.currentTarget.dataset.key || '';
    if (!key) return;
    wx.navigateTo({ url: `/pages/manage/badgeDef/achievementEditor/achievementEditor?mode=badge&key=${key}` });
  },

  async loadBadgeDefs() {
    if (this.data.catLoading) return;
    this.setData({ catLoading: true, catError: '' });
    try {
      const { result: total } = await app.cloud.db.collection('badge_def').count({});
      const rows = [];
      while (rows.length < total) {
        const { result: batch } = await app.cloud.db.collection('badge_def').find({}, { skip: rows.length, limit: 100 });
        if (!batch?.length) break;
        rows.push(...batch);
      }
      const badgeDefs = await Promise.all(rows.map(async badge => ({
        ...badge,
        img: badge.img ? await signCosUrl(badge.img) : '',
        count: (await app.cloud.db.collection('badge').count({ badgeDef: badge._id })).result || 0,
      })));
      const levels = [...new Set([...Object.keys(levelOrderMap), ...badgeDefs.map(badge => badge.level)])];
      this.setData({
        badgeDefs,
        catGroups: levels.map(level => ({ level, items: badgeDefs.filter(badge => badge.level === level) })).filter(group => group.items.length),
      });
      await this.loadWeights();
    } catch (error) {
      this.setData({ catError: '猫猫徽章读取失败，请重试' });
    } finally {
      this.setData({ catLoading: false });
    }
  },

  // 读取当前生效的抽取概率；未保存的修改不覆盖
  async loadWeights() {
    if (this.data.weightsDirty) return;
    let res = null;
    try {
      res = await api.getBadgeProbs();
    } catch (error) {
      console.warn('读取抽取概率失败', error);
    }
    if (!res?.ok || !res.weights) return;
    this.jsData.weightLevels = Object.keys(res.weights);
    this.jsData.presentLevels = res.levels || [];
    // 初值就是用户现在看到的概率；没有徽章或抽不到的等级为 0
    this.jsData.savedRates = roundRates(res.probs || [], this.jsData.weightLevels);
    this.jsData.rateInputs = Object.fromEntries(this.jsData.weightLevels.map(level => [level, String(this.jsData.savedRates[level])]));
    this.refreshWeightRows();
  },

  onWeightInput(e) {
    this.jsData.rateInputs[e.currentTarget.dataset.level] = e.detail.value;
    this.refreshWeightRows();
  },

  // 管理员直接填各等级概率（%）。还没有徽章的等级锁定为 0；最低一个有徽章的等级不用填，自动补齐到 100
  refreshWeightRows() {
    const { presentLevels, weightLevels, rateInputs, savedRates } = this.jsData;
    const autoLevel = [...presentLevels].pop();
    const editable = presentLevels.filter(level => level !== autoLevel);
    const values = Object.fromEntries(weightLevels.map(level => [level, 0]));
    editable.forEach(level => { values[level] = rateInputs[level] === '' ? NaN : Number(rateInputs[level]); });
    const filled = roundRate(editable.reduce((acc, level) => acc + (values[level] || 0), 0));
    if (autoLevel) values[autoLevel] = roundRate(100 - filled);
    const invalid = editable.find(level => !Number.isFinite(values[level]) || values[level] < 0);
    let weightError = '';
    if (invalid) weightError = `请填写 ${invalid} 级的概率`;
    else if (filled > 100) weightError = `${editable.join('、')} 级合计 ${filled}%，超过了 100%`;
    this.jsData.rateValues = values;
    this.setData({
      weightRows: !autoLevel ? [] : weightLevels.map(level => ({
        level,
        hasBadge: presentLevels.includes(level),
        auto: level === autoLevel,
        value: editable.includes(level) ? rateInputs[level] : String(Math.max(0, values[level])),
        width: weightError ? 0 : Math.max(0, values[level]),
      })),
      weightHint: '合计 100%',
      weightError,
      weightsDirty: weightLevels.some(level => values[level] !== savedRates[level]),
    });
    this.syncDirty();
  },

  async saveWeights() {
    if (this.data.savingWeights || !this.data.weightsDirty || this.data.weightError) return;
    this.setData({ savingWeights: true });
    try {
      const weights = { ...this.jsData.rateValues };
      const res = await api.setBadgeWeights(weights);
      if (!res?.ok) throw new Error(res?.msg || '保存失败');
      this.jsData.savedRates = weights;
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败', icon: 'none' });
    } finally {
      this.setData({ savingWeights: false });
      this.refreshWeightRows();
    }
  },

  // 修改
  onEdit(e) {
    if (!this.data.canEdit) return;
    const id = e.currentTarget.dataset.id || '';
    wx.navigateTo({
      url: `/pages/manage/badgeDef/addBadgeDef/addBadgeDef${id ? `?id=${encodeURIComponent(id)}` : ''}`,
    });
  },

  // 徽章兑换码
  onBadgeCode() {
    wx.navigateTo({
      url: '/pages/manage/badgeCode/badgeCode',
    });
  },
})
