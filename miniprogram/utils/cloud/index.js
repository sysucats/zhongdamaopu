// ============================================================
// 云能力统一入口：业务代码只用 app.cloud 这一个对象
//
//   function / db / file / user / transport 五个面，映射关系：
//
//   function.invoke(name, data) → callFunction({ name, data })
//   db.collection(x).find/...   → callFunction('unionOp', { unionAction: 'dbOp' })，见 db.js
//   user.getInfo()              → 本地登录态，见 auth.js
//   file.uploadFile             → cloud.uploadFile
//   transport.setTimeout        → callFunction 的 timeout 参数
// ============================================================

const { createAuth } = require('./auth')
const { createDb } = require('./db')

// 默认超时 5s；长耗时函数会临时调大（见 cloudApi.catFace）
const DEFAULT_TIMEOUT = 5000
// 支付宝云的微信小程序运行时标识，必须显式指定
const RUNTIME_WEICHAT_MINI = 'WEICHAT_MINI'

function assertConfig(cfg) {
  // endpoint 可以不填：SDK 会用 https://{envId}.api-hz.cloudbasefunction.cn 兜底
  const required = ['envId', 'secretId', 'secretKey']
  const missing = required.filter(key => !cfg || !cfg[key])
  if (missing.length) {
    throw new Error(`支付宝云配置缺失: ${missing.join(', ')}（见 config.js → alipay_cloud）`)
  }
  return cfg
}

// Web SDK 需要一个 request 实现；在微信里用 wx.request 顶上。
// 注意：SDK 期望返回的 data 已经按 responseDataType 解析好，不是原始字符串。
function createWxRequest() {
  return {
    request(url, options) {
      const opts = options || {}
      const wantBuffer = opts.responseDataType === 'arraybuffer'
      return new Promise((resolve, reject) => {
        wx.request({
          url,
          method: (opts.method || 'GET').toUpperCase(),
          header: opts.headers || {},
          // SDK 已经把 body 序列化成字符串了，直接透传
          data: opts.body,
          timeout: opts.timeout || DEFAULT_TIMEOUT,
          responseType: wantBuffer ? 'arraybuffer' : 'text',
          success(res) {
            let data = res.data
            // text 模式下 SDK 期望拿到已解析对象（它自己的 fetch 实现会调用 json()）
            if (!wantBuffer && typeof data === 'string') {
              try { data = JSON.parse(data) } catch (e) { /* 非 JSON 就原样返回 */ }
            }
            resolve({ status: res.statusCode, headers: res.header || {}, data })
          },
          fail(err) { reject(err) },
        })
      })
    },
  }
}

// 文件上传/下载在微信里同样要换成 wx 的 API
function createWxFileUploader() {
  return {
    upload(param) {
      return new Promise((resolve, reject) => {
        wx.uploadFile({
          url: param.uploadURL,
          filePath: param.fileContent,
          name: 'file',
          success(res) {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(`uploadFile http ${res.statusCode}`))
              return
            }
            resolve({ statusCode: res.statusCode })
          },
          fail(err) { reject(err) },
        })
      })
    },
    download(param) {
      return new Promise((resolve, reject) => {
        wx.downloadFile({
          url: param.downloadURL,
          success(res) {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(`downloadFile http ${res.statusCode}`))
              return
            }
            resolve({ statusCode: res.statusCode, tempFilePath: res.tempFilePath })
          },
          fail(err) { reject(err) },
        })
      })
    },
  }
}

/**
 * 创建 app.cloud 对象
 * @param {object} cfg config.js 里的 alipay_cloud
 */
function createCloud(cfg) {
  const conf = assertConfig(cfg)
  const sdkModule = require('@alipay/faas-web-sdk')
  const Cloud = sdkModule.Cloud || sdkModule.default || sdkModule

  const sdk = new Cloud({
    endpoint: conf.endpoint,
    appId: conf.appId,
    envId: conf.envId,
    secretId: conf.secretId,
    secretKey: conf.secretKey,
    runtime: RUNTIME_WEICHAT_MINI,
    // 字段名就是 fetch（SDK 里是个 { request(url, options) } 的鸭子类型对象）
    fetch: createWxRequest(),
    fileUploader: createWxFileUploader(),
  })
  sdk.init()

  const auth = createAuth(sdk)

  // cloudApi.catFace 会临时把超时调大
  const transport = {
    timeoutOption: DEFAULT_TIMEOUT,
    setTimeout(ms) {
      this.timeoutOption = typeof ms === 'number' && ms > 0 ? ms : DEFAULT_TIMEOUT
    },
  }

  // timeoutMs 可选：单次调用单独指定超时，不动全局 transport（并发调用不会互相踩）。
  // 默认仍走 transport.timeoutOption，长耗时动作由调用方显式传入。
  async function invoke(name, data, timeoutMs) {
    const payload = Object.assign({}, data)
    let session = await auth.ensureLogin()
    payload.__token = session.token

    const timeout = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : transport.timeoutOption
    const call = () => sdk.callFunction({
      name,
      data: payload,
      timeout,
    })

    let res = await call()
    let result = res && res.result

    // 登录态过期 / 被清理：重登一次再试，避免整页报错
    if (result && result.needLogin) {
      session = await auth.ensureLogin(true)
      payload.__token = session.token
      res = await call()
      result = res && res.result
    }

    return { result }
  }

  const callUnionOp = async (data) => (await invoke('unionOp', data)).result

  return {
    init() {},
    transport,
    function: { invoke },
    db: createDb(callUnionOp),
    user: {
      async getInfo() {
        const session = await auth.ensureLogin()
        return { success: true, result: { user: { oAuthUserId: session.openid } } }
      },
    },
    file: {
      async uploadFile(options) {
        const res = await sdk.uploadFile({
          cloudPath: options.cloudPath,
          fileContent: options.filePath,
        })
        const fileID = res && res.fileID
        let fileUrl = ''
        if (fileID) {
          try {
            const urlRes = await sdk.getTempFileURL({ fileList: [fileID] })
            const item = urlRes && urlRes.fileList && urlRes.fileList[0]
            fileUrl = (item && item.tempFileURL) || ''
          } catch (e) {
            console.log('[cloud] getTempFileURL failed:', e && e.message)
          }
        }
        return { fileID, fileId: fileID, fileUrl }
      },
    },
    // 迁移期排查用：能拿到原始 sdk 和登录态
    _sdk: sdk,
    _auth: auth,
  }
}

module.exports = { createCloud, DEFAULT_TIMEOUT }
