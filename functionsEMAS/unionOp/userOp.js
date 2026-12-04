module.exports = async (ctx) => {
  const openid = ctx.args?.openid
  // 2026-09-19 加固：身份取不到（未登录/匿名会话）时不得继续——
  // 否则 op:'get' 会新建一条 openid 为空的脏记录。
  if (!openid) {
    return { errMsg: 'not logged in', ok: false }
  }
  const op = ctx.args?.op
  switch (op) {
    case 'get': {
      // 获取用户，如果没有就新建一个
      const {
        result: user
      } = await ctx.mpserverless.db.collection('user').findOne({
        openid: openid
      });
      if (user) {
        return user;
      }
      const {
        result: count
      } = await ctx.mpserverless.db.collection('user').count({});
      let newUser = {
        'openid': openid
      };
      if (count === 0) {
        newUser['manager'] = 99;
      }
      // 同一微信身份使用固定主键，依赖已有 _id 唯一约束原子创建。
      // 旧用户沿用上方已查到的原记录，不改变历史主键。
      await ctx.mpserverless.db.collection('user').updateOne(
        { _id: `wx_${openid}` },
        { $setOnInsert: newUser },
        { upsert: true }
      );
      const {
        result
      } = await ctx.mpserverless.db.collection('user').findOne({
        openid: openid
      });
      return result;
    }
    case 'update': {
      const {
        result: targetUser
      } = await ctx.mpserverless.db.collection('user').findOne({
        openid: openid
      });
      if (!targetUser || (ctx.args.user?._id && ctx.args.user._id !== targetUser._id)) {
        return { ok: false, errMsg: 'can only update your own info' };
      }
      await updateUser(ctx, ctx.args.user || {}, targetUser._id, true);
      const {
        result
      } = await ctx.mpserverless.db.collection('user').findOne({
        openid: openid
      });
      return result;
    }
    case 'updateRole': {
      // 2026-09-19 加固：此分支原本无任何权限校验，任何人可自封 manager 99。
      // 现在：调用者必须已是最高管理员（>=99）；且任何人不得修改自己的 manager 等级。
      if (!openid) {
        return { errMsg: 'not logged in', ok: false };
      }
      const {
        result: me
      } = await ctx.mpserverless.db.collection('user').findOne({
        openid: openid
      });
      const myLevel = (me && me.manager) ? me.manager : 0;
      if (myLevel < 99) {
        return { errMsg: 'not a manager', ok: false };
      }
      const input = ctx.args.user || {};
      var user = pick(input, ['manager', 'role']);
      const targetOpenid = input.openid || openid;
      if (String(targetOpenid) === String(openid) && user.manager !== undefined) {
        return { errMsg: 'cannot change your own manager level', ok: false };
      }
      const {
        result
      } = await ctx.mpserverless.db.collection('user').updateOne({
        openid: targetOpenid
      }, {
        $set: user
      });
      console.log('[userOp] updateRole by ' + openid + ' -> ' + targetOpenid + ' fields=' + JSON.stringify(Object.keys(user)));
      return result;
    }
    case 'list': {
      // 管理员在医疗记录里选「主导人」用：按昵称搜索用户（只返回昵称/头像，供勾选）
      const { result: me } = await ctx.mpserverless.db.collection('user').findOne({ openid });
      const myLevel = (me && me.manager) ? me.manager : 0;
      // 与医疗记录编辑同级
      if (myLevel < 2) {
        return { ok: false, errMsg: 'not a manager', result: [] };
      }
      const keyword = String(ctx.args.keyword || '').trim().slice(0, 20);
      const limit = Math.min(Math.max(Number(ctx.args.limit) || 30, 1), 50);
      let users = [];
      try {
        const query = {};
        if (keyword) {
          // 转义正则元字符，避免用户输入被当作模式
          const safe = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          query['userInfo.nickName'] = { $regex: safe, $options: 'i' };
        }
        const { result } = await ctx.mpserverless.db.collection('user').find(query, { limit });
        users = result || [];
      } catch (error) {
        // 个别环境不支持 $regex：退回「取一批再本地过滤」
        console.warn('[userOp] list 模糊查询失败，改用本地过滤:', error && error.message);
        const { result } = await ctx.mpserverless.db.collection('user').find({}, { limit: 200 });
        const all = result || [];
        users = keyword
          ? all.filter(u => String((u.userInfo && u.userInfo.nickName) || '').includes(keyword))
          : all;
      }
      const list = users.map(u => ({
        openid: u.openid || '',
        name: (u.userInfo && u.userInfo.nickName) || '',
        avatarUrl: (u.userInfo && u.userInfo.avatarUrl) || '',
      })).filter(u => u.openid && u.name).slice(0, limit);
      return { ok: true, result: list };
    }
    default: {
      return "unknown op: " + op;
    }
  }
};

function pick(input, fields) {
  return Object.fromEntries(fields.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
}

// 资料只写展示字段；权限由最高管理员维护，统计字段不接受客户端更新。
async function updateUser(ctx, input, targetId, profileOnly = false) {
  const db = ctx.mpserverless.db, openid = ctx.args.openid;
  const { result: caller } = await db.collection('user').findOne({ openid });
  if (!caller) return { ok: false, errMsg: 'user not found' };
  const own = targetId === caller._id;
  const admin = !profileOnly && caller.manager >= 99;
  if (!own && !admin) return { ok: false, errMsg: 'not allowed' };
  const fields = profileOnly ? ['userInfo'] : [
    ...(own ? ['userInfo', 'showcase_achievements', 'mapAccess'] : []),
    ...(admin ? ['manager', 'role', 'mapAccess'] : []),
  ];
  const data = pick(input, fields);
  if (!Object.keys(data).length) return { ok: false, errMsg: 'no editable fields' };
  return db.collection('user').updateOne({ _id: targetId }, { $set: { ...data, mdate: new Date() } });
}

module.exports.updateUser = updateUser;
