const hasVerifiedEmail = require('../web-assets/js/email-verification')
const createAccountsConnector = require('../session-connector')
const { decodeToken } = require('./token')

let requestToken
let mock = false
let token = ''

export function configureConnector({ connectorUrl, frameId, mockMode, mockToken }) {
  if (mockMode) {
    mock = true
    token = mockToken
  } else if (requestToken) {
    console.warn('tc-accounts connector can only be configured once, this request has been ignored.')
  } else {
    requestToken = createAccountsConnector(connectorUrl, frameId)
  }
}

export async function getFreshToken() {
  if (mock) {
    if (token) return token
    throw new Error('connector is running in mock mode, but no token has been specified.')
  }
  if (!requestToken) throw new Error('connector has not yet been configured.')
  const fresh = await requestToken()
  if (!hasVerifiedEmail(decodeToken(fresh))) throw new Error('EMAIL_VERIFICATION_REQUIRED')
  return fresh
}
