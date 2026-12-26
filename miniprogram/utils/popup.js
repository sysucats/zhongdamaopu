// Every exit path asks before the controlled popup starts its closing animation.
export async function confirmDiscard(owner, initialValue, currentValue) {
  if (JSON.stringify(initialValue) === JSON.stringify(currentValue)) return true;
  if (owner._discardConfirmation) return owner._discardConfirmation;
  owner._discardConfirmation = new Promise(resolve => {
    wx.showModal({
      title: '放弃修改？',
      content: '未保存的修改将丢失。',
      confirmText: '放弃修改',
      cancelText: '继续编辑',
      success: result => resolve(!!result.confirm),
      fail: () => resolve(false),
    });
  });
  try {
    return await owner._discardConfirmation;
  } finally {
    owner._discardConfirmation = null;
  }
}

// 编辑页的「有没有没保存的内容」：data.dirty 控制保存按钮能不能点，同时决定返回时要不要先问一句。
export function setUnsaved(page, dirty) {
  if (!!page.data.dirty === dirty) return;
  page.setData({ dirty });
  if (dirty) wx.enableAlertBeforeUnload?.({ message: '有内容还没保存，确定离开吗？' });
  else wx.disableAlertBeforeUnload?.();
}

// 输入框给的都是字符串，空值和没填过、数字和同样的数字文本都算没变
function snapshot(value) {
  return JSON.stringify(value, (key, item) => {
    if (item === '' || item === null || item === undefined) return undefined;
    return typeof item === 'object' ? item : String(item);
  });
}

// 加载完、保存成功后记下当前内容，之后每次改动都调 syncUnsaved 和它比
export function markSaved(page, value) {
  page._savedSnapshot = snapshot(value);
  setUnsaved(page, false);
}

export function syncUnsaved(page, value) {
  if (page._savedSnapshot === undefined) return;
  setUnsaved(page, snapshot(value) !== page._savedSnapshot);
}
