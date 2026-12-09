var script = document.createElement('script');
script.src = "https://cdn.auth0.com/js/auth0-spa-js/1.10/auth0-spa-js.production.js";
script.type = 'text/javascript';
script.defer = true;
document.getElementsByTagName('head').item(0).appendChild(script);

/** 
 * read query string  
 * 
 */
const qs = (function (a) {
    if (a == "") return {};
    let b = {};
    for (let i = 0; i < a.length; ++i) {
        let p = a[i].split('=', 2);
        if (p.length == 1)
            b[p[0]] = "";
        else
            b[p[0]] = decodeURIComponent(p[1].replace(/\+/g, " "));
    }
    return b;
})(window.location.search.substr(1).split('&'));

const authSetup = function () {

    let domain = 'auth.{{DOMAIN}}';
    
    const onboardingWizardUrl = 'https://onboarding.{{DOMAIN}}/';
  
    const clientId = '{{AUTH0_CLIENT_ID}}';
    let clientReady;
    let renewal;
    let sessionChanged = false;
    const logoutMarker = 'tcAccountsLoggedOut';
    const sessionChangeKey = 'tc-accounts-session-change';
    const tcJWTCookie = 'tcjwt';
    const tcSSOCookie = 'tcsso';
    const refreshTokenInterval = 30000; // in milliseconds
    const refreshTokenOffset = 65; // in seconds  
    const shouldLogout = qs['logout'];
    const regSource = qs['regSource'];
    const utmSource = qs['utm_source'];
    const utmMedium = qs['utm_medium'];
    const utmCampaign = qs['utm_campaign'];
    const loggerMode = "{{LOGGERMODE}}";
    const IframeLogoutRequestType = "LOGOUT_REQUEST";
    const enterpriseCustomers = ['zurich', 'cs'];
    const mode = qs['mode'] || 'signIn';
    const devSession = window.location.hostname === 'accounts-auth0.topcoder-dev.com';
    const recovery = devSession && qs['recoverSession'] === '1';
    let returnAppUrl = recovery ? qs['retUrl'] : handleSpecificReturnUrl(qs['retUrl'], 'retUrl');
    let appUrl = qs['appUrl'] || false;
    const discord_pattern = '{{DISCORD_URL_PATTERN}}';

    if (utmSource &&
        (utmSource != 'undefined') &&
        (enterpriseCustomers.indexOf(utmSource) > -1)) {
        domain = "{{AUTH0DOMAIN}}";
        if (!recovery) returnAppUrl += '&utm_source=' + utmSource;
    }


    var auth0 = null;
    var isAuthenticated = false;
    var idToken = null;
    var callRefreshTokenFun = null;
    var host = window.location.protocol + "//" + window.location.host
    const trustedDomains = ['www.topcoder.com', 'www.topcoder-dev.com', 'topcoder-dev.com', 'topcoder.com', 'wipro.com'];

    function logError(label, details) {
        try {
            console.error("[tc-auth-lib] " + label, details);
        } catch (e) {
            // no-op
        }
        logger(label, details);
    }

    function getAuthErrorContext(extra) {
        const context = {
            url: window.location.href,
            error: qs['error'],
            error_description: qs['error_description'],
            state: qs['state'],
            code: qs['code'],
            appUrl: appUrl,
            returnAppUrl: returnAppUrl,
            domain: domain
        };
        if (extra && typeof extra === 'object') {
            Object.keys(extra).forEach(function (key) {
                context[key] = extra[key];
            });
        }
        return context;
    }

    const urlValidator = function (url) {
        try {
            // Recovery destinations have already been decoded once by the query parser.
            const parsedUrl = new URL(recovery ? url : decodeURIComponent(url));
            const hostname = parsedUrl.hostname.toLowerCase();

            if (recovery) {
                return parsedUrl.protocol === 'https:' && !parsedUrl.username && !parsedUrl.password && !parsedUrl.port
                    && (hostname === 'topcoder-dev.com' || hostname.endsWith('.topcoder-dev.com'));
            }

            const isTrustedUrl = trustedDomains.some(domain =>
              hostname === domain || hostname.endsWith('.' + domain)
            );

            const isSafeScheme = ['http:', 'https:'].includes(parsedUrl.protocol);

            return isTrustedUrl && isSafeScheme;
        } catch (e) {
            return false;
        }
    }

    const init = function () {
        if ((!!returnAppUrl && !urlValidator(returnAppUrl)) || (!!appUrl && !urlValidator(appUrl))) {
            if (recovery) showRecoveryError();
            return;
        }
        if (!recovery) correctOldUrl();
        changeWindowMessage();
        // Only the two configured tenant aliases may receive a refresh credential.
        const existing = getCookie(tcJWTCookie);
        if (existing && !utmSource) {
            try {
                const issuer = new URL(decodeToken(existing).iss).origin;
                if (issuer === 'https://{{AUTH0DOMAIN}}') domain = '{{AUTH0DOMAIN}}';
            } catch (_) { /* Missing or malformed cookies cannot select an issuer. */ }
        }
        clientReady = createAuth0Client({
            domain: domain,
            client_id: clientId,
            cacheLocation: 'memory',
            useRefreshTokens: true
        }).then(async function (client) {
            // A restarted tab can still have a valid member JWT after the SDK hint
            // has expired. Acquire its in-memory grant while SSO is available.
            if (window.parent !== window && !shouldLogout && !getCookie(logoutMarker) && isLoggedIn()
                && !await client.isAuthenticated()) {
                try { await client.getTokenSilently({ timeoutInSeconds: 15 }); }
                catch (_) { /* Keep the valid cookies and retry on their renewal schedule. */ }
            }
            return client;
        });
        clientReady.then(_init).catch(function (e) {
            if (recovery) {
                showRecoveryError();
                return;
            }
            logError("Error occurred in initializing auth0 object", getAuthErrorContext({ errorObject: e }));
            if (window.parent === window) showRecoveryError();
        });
        if (!recovery) window.addEventListener("message", receiveMessage, false);
        window.addEventListener('storage', function (event) {
            if (event.key === sessionChangeKey && window.parent !== window) {
                sessionChanged = true;
                window.location.reload();
            }
        });

        // Capture runtime failures that can appear as generic "unrecoverable_error" in UI.
        window.addEventListener("error", function (event) {
            logError("Window runtime error", getAuthErrorContext({
                message: event && event.message,
                filename: event && event.filename,
                lineno: event && event.lineno,
                colno: event && event.colno,
                errorObject: event && event.error
            }));
        });

        window.addEventListener("unhandledrejection", function (event) {
            logError("Unhandled promise rejection", getAuthErrorContext({
                reason: event && event.reason
            }));
        });
    };

    function isVerifiedToken(token) {
        try { return hasVerifiedEmail(decodeToken(token)); }
        catch (error) { return false; }
    }

    // Dev APIs limit the original issued lifetime, even near the end of an old session.
    function hasCompatibleLifetime(token) {
        if (!devSession) return true;
        try {
            const { iat, exp } = decodeToken(token);
            return Number.isFinite(iat) && Number.isFinite(exp) && exp > iat && exp - iat <= 86400;
        } catch (e) {
            return false;
        }
    }

    function showRecoveryError() {
        document.getElementById('page-title-heading').textContent = 'Sign-in could not be completed';
        const message = document.getElementById('loading_message_p');
        message.textContent = 'If this continues, contact Topcoder Support. ';
        const destination = appUrl || returnAppUrl;
        if (recovery && urlValidator(destination)) {
            const link = document.createElement('a');
            link.textContent = 'Try signing in again';
            link.href = host + '?recoverSession=1&retUrl=' + encodeURIComponent(destination);
            if (utmSource) link.href += '&utm_source=' + encodeURIComponent(utmSource);
            message.appendChild(link);
        }
    }

    async function recoverSession() {
        const callback = !!appUrl;
        try {
            if (callback) {
                await auth0.handleRedirectCallback();
            } else {
                const previous = getCookie(tcJWTCookie);
                if (previous && !hasCompatibleLifetime(previous)) {
                    clearCookie(tcJWTCookie);
                    clearCookie(tcSSOCookie);
                }
                await auth0.getTokenSilently({ ignoreCache: true, timeoutInSeconds: 15 });
            }
            const claims = await auth0.getIdTokenClaims();
            if (!claims || !hasCompatibleLifetime(claims.__raw) || isTokenExpired(claims.__raw)) {
                throw new Error('Session lifetime is incompatible');
            }
            await storeToken(claims);
        } catch (error) {
            if (requiresActivation(error)) {
                showActivationRequired();
            } else if (callback) {
                showRecoveryError();
            } else {
                const options = loginOptions();
                options.redirect_uri = host + '?appUrl=' + encodeURIComponent(returnAppUrl) + '&recoverSession=1';
                if (utmSource) options.redirect_uri += '&utm_source=' + encodeURIComponent(utmSource);
                options.prompt = 'login';
                await auth0.loginWithRedirect(options).catch(showRecoveryError);
            }
        }
    }

    function requiresActivation(error) {
        const message = error && (error.error_description || error.message || error.code);
        return typeof message === 'string' && (message.includes('EMAIL_VERIFICATION_REQUIRED') ||
            message.includes('Activate your account before logging in.'));
    }

    function showActivationRequired() {
        clearInterval(callRefreshTokenFun);
        clearAllCookies();
        window.location.assign(host + '/activation_required.html');
    }

    const _init = function (authObj) {
        auth0 = authObj
        if (requiresActivation(qs)) {
            showActivationRequired();
            return;
        }
        if (recovery) {
            if (!urlValidator(appUrl || returnAppUrl)) {
                showRecoveryError();
                return;
            }
            return recoverSession();
        }
        if (qs['code'] && qs['state']) {
            auth0.handleRedirectCallback().then(function (data) {
                logger('handleRedirectCallback() success: ', data);
                showAuth0Info();
                storeToken();
            }).catch(function (e) {
                if (requiresActivation(e)) { showActivationRequired(); return; }
                logError("handleRedirectCallback() error", getAuthErrorContext({ errorObject: e }));
            });
        } else if (shouldLogout) {
            host = returnAppUrl ? decodeURIComponent(returnAppUrl) : host;
            logout();
            return;
        } else if (!isLoggedIn() && returnAppUrl) {
            login();
        } else if (qs['error'] && qs['state']) {
            var error_description = encode(qs['error_description']);
            logError("Error in executing callback()", getAuthErrorContext({
                encoded_error_description: error_description
            }));
            showLoginError(error_description, appUrl);
        } else {
            logger("User already logged in", true);
            postLogin();
        }
        showAuthenticated();
    };

    const showAuthenticated = function () {
        auth0.isAuthenticated().then(function (isAuthenticated) {
            isAuthenticated = isAuthenticated;
            logger("_init:isAuthenticated", isAuthenticated);
        });
    };

    // The poller and all iframe requests share one exchange. In a new browser
    // context the SDK falls back to silent SSO when its memory cache is empty.
    function renewCookies() {
        if (!renewal) renewal = exchange().finally(function () { renewal = null; });
        return renewal;
    }

    async function exchange() {
        const before = getCookie(tcJWTCookie);
        if (before && !isVerifiedToken(before)) {
            clearAllCookies();
            throw new Error('EMAIL_VERIFICATION_REQUIRED');
        }
        if (isLoggedIn()) return;
        if (getCookie(logoutMarker)) throw Object.assign(new Error('Signed out'), { error: 'login_required' });
        const client = auth0 || await clientReady;
        await client.getTokenSilently({ ignoreCache: true, timeoutInSeconds: 15 });
        const claims = await client.getIdTokenClaims();
        const current = getCookie(tcJWTCookie);
        if (sessionChanged || getCookie(logoutMarker) || (current && current !== before)) {
            if (!sessionChanged && !getCookie(logoutMarker) && isLoggedIn()) return;
            throw new Error('Session changed during renewal');
        }
        if (!writeSessionCookies(claims)) {
            clearAllCookies();
            throw new Error('EMAIL_VERIFICATION_REQUIRED');
        }
        if (callRefreshTokenFun == null) callRefreshTokenFun = setInterval(refreshToken, refreshTokenInterval);
    }

    function writeSessionCookies(claims) {
        const active = Object.keys(claims).find(key => key === 'active' || key.endsWith('/active'));
        if (claims[active] !== true || !hasVerifiedEmail(claims)) return false;
        const token = claims.__raw;
        const expiry = getTokenExpirationDate(token);
        if (!expiry || !Number.isFinite(expiry.getTime()) || !hasCompatibleLifetime(token) || isTokenExpired(token)) {
            throw new Error('Session lifetime is incompatible');
        }
        const ssoKey = Object.keys(claims).find(key => key === tcSSOCookie || key.endsWith('/' + tcSSOCookie));
        const sso = claims[ssoKey] || '';
        setDomainCookie(tcJWTCookie, token, expiry);
        setDomainCookie(tcSSOCookie, sso, expiry);
        if (getCookie(tcJWTCookie) !== token || (getCookie(tcSSOCookie) || '') !== sso) {
            throw new Error('Unable to store renewed session cookies');
        }
        return true;
    }

    function notifySessionChange() {
        try { window.localStorage.setItem(sessionChangeKey, String(Date.now())); }
        catch (_) { /* Storage can be disabled by browser privacy settings. */ }
    }

    function refreshToken() {
        return renewCookies().catch(function (error) {
            if (error.error === 'login_required' || error.error === 'invalid_grant' || requiresActivation(error)) {
                clearInterval(callRefreshTokenFun);
                callRefreshTokenFun = null;
            }
        });
    }

    const showAuth0Info = function () {
        auth0.getUser().then(function (user) {
            logger("User Profile: ", user);
        });
        auth0.getIdTokenClaims().then(function (claims) {
            idToken = claims.__raw;
            logger("JWT Token: ", idToken);
        });
    };

    function loginOptions() {
        return {
            redirect_uri: host + '?appUrl=' + returnAppUrl,
            reg_source: regSource,
            utm_source: utmSource,
            utm_campaign: utmCampaign,
            utm_medium: utmMedium,
            returnUrl: returnAppUrl,
            mode: mode
        };
    }

    const login = function () {
        logger('returnUrl', returnAppUrl);
        auth0.loginWithRedirect(loginOptions())
            .then(function () {
                auth0.isAuthenticated().then(function (isAuthenticated) {
                    isAuthenticated = isAuthenticated;
                    if (isAuthenticated) {
                        showAuth0Info();
                        storeToken();
                        postLogin();
                    }
                });
            });
    };

    const logout = function () {
        sessionChanged = true;
        document.cookie = logoutMarker + '=1; Secure; SameSite=Lax; path=/';
        notifySessionChange();
        clearAllCookies();
        auth0.logout({
            returnTo: host
        });
    };

    const clearAllCookies = function () {
        // TODO  
        clearCookie(tcJWTCookie);
        clearCookie(tcSSOCookie);

        // to clear any old session
        clearCookie('auth0Jwt');
        clearCookie('zendeskJwt');
        clearCookie('auth0Refresh');
        // for scorecard
        clearCookie('JSESSIONID');
    }

    const isLoggedIn = function () {
        var token = getCookie(tcJWTCookie);
        try { return !!token && isVerifiedToken(token) && hasCompatibleLifetime(token) && !isTokenExpired(token); }
        catch (error) { return false; }
    };

    const redirectToOnboardingWizard = function () {
        logger("redirect to onboarding wizard");
        window.location = onboardingWizardUrl
    }

    const redirectToApp = function () {
      logger("redirect to app", appUrl);
      if (appUrl) {
        hookRedirect(appUrl);
      }
    };

    const postLogin = function () {
        if (isLoggedIn() && returnAppUrl) {
            auth0.isAuthenticated().then(function (isAuthenticated) {
                if (isAuthenticated) {
                    hookRedirect(returnAppUrl);
                } else {
                    login(); // old session exist case
                }
            });
        }
        logger('calling postLogin: ', true);
        logger('callRefreshTokenFun: ', callRefreshTokenFun);
        if (callRefreshTokenFun != null) {
            clearInterval(callRefreshTokenFun);
        }
        // An anonymous connector waits for its parent to request authentication.
        if (!getCookie(tcJWTCookie)) return;
        refreshToken();
        callRefreshTokenFun = setInterval(refreshToken, refreshTokenInterval);
    }

    const storeToken = function (renewedClaims) {
        const claimsPromise = renewedClaims ? Promise.resolve(renewedClaims) : auth0.getIdTokenClaims();
        return claimsPromise.then(function (claims) {

            
            let showOnboardingWizard = false;
            Object.keys(claims).forEach(key => {
                logger('Checking key', key);
                if (key.indexOf('onboarding_wizard') !== -1) {
                    if (claims[key] === 'show' || claims[key] === 'useRetUrl') {
                        showOnboardingWizard = claims[key];
                    }
                }
            });

            logger('Show Onboarding Wizard', showOnboardingWizard);

            if (writeSessionCookies(claims)) {
                document.cookie = logoutMarker + '=; Max-Age=0; Secure; SameSite=Lax; path=/';
                notifySessionChange();
                if (showOnboardingWizard) {
                    logger('Take user to onboarding wizard', showOnboardingWizard);
                    if (showOnboardingWizard === 'useRetUrl') {
                        setDomainCookie('returnAfterOnboard', qs['appUrl'] || qs['retUrl']);
                    }
                    redirectToOnboardingWizard(returnAppUrl);
                } 
                else {
                    // session still active, but app calling login
                    if (!appUrl && returnAppUrl) {
                        appUrl = returnAppUrl
                    }
                    if (recovery) window.location.replace(appUrl);
                    else redirectToApp();
                }
            } else {
                showActivationRequired();
            }
        }).catch(function (e) {
            if (recovery) throw e;
            logger("Error in fetching token from auth0: ", e);
        });
    };

    /////// Token.js 

    function getTokenExpirationDate(token) {
        const decoded = decodeToken(token);
        if (typeof decoded.exp === 'undefined') {
            return null;
        }
        const d = new Date(0); // The 0 here is the key, which sets the date to the epoch
        d.setUTCSeconds(decoded.exp);
        return d;
    }

    function decodeToken(token) {
        const parts = token.split('.');

        if (parts.length !== 3) {
            throw new Error('The token is invalid');
        }

        const decoded = urlBase64Decode(parts[1])

        if (!decoded) {
            throw new Error('Cannot decode the token');
        }

        // covert base64 token in JSON object
        let t = JSON.parse(decoded);
        return t;
    }

    function isTokenExpired(token, offsetSeconds = refreshTokenOffset) {
        const d = getTokenExpirationDate(token)

        if (d === null) {
            return false;
        }

        // Token expired?
        return !(d.valueOf() > (new Date().valueOf() + (offsetSeconds * 1000)));
    }

    function urlBase64Decode(str) {
        let output = str.replace(/-/g, '+').replace(/_/g, '/')

        switch (output.length % 4) {
            case 0:
                break;

            case 2:
                output += '=='
                break;

            case 3:
                output += '='
                break;

            default:
                throw 'Illegal base64url string!';
        }
        return decodeURIComponent(escape(atob(output))); //polyfill https://github.com/davidchambers/Base64.js
    }

    function getCookie(name) {
        const v = document.cookie.match('(^|;) ?' + name + '=([^;]*)(;|$)');
        return v ? v[2] : undefined;
    }
    // end token.js 

    // XSS rules
    const encode = function(str) {
        str = str.replace(/[\x26\x0A\<>'"]/g,function(str){return"&#"+str.charCodeAt(0)+";"})
        return String(str).replace(/[^\w. ]/gi, function(c){
            return '&#'+c.charCodeAt(0)+';';
          });
    }
    // end XSS rules

    function getHostDomain() {
      const hostname = window.location.hostname;
      const parts = hostname.split(".");
      if (parts.length >= 2) {
        return "; domain=." + parts.slice(-2).join(".");
      } else {
        return "";
      }
    }

    function correctOldUrl() {
        const pattern = '#!/member';
        const sso_pattern = '/#!/sso-login';
        const logout_pattern = '/#!/logout?';

        const url = window.location.href;

        const result = url.match(/^(.+)(\#!\/(.+)\?)(.+)/);

        if (result) {
            try {
                const newUrl = result[1] + "?" + result[4];
                logger("new url: ", newUrl);
                window.location.href = newUrl;
            } catch (e) {
                logger("Creating new url error: ", e.message);
            }
        }
        // Need to cleanup below code, should never execute
        if (window.location.href.indexOf(pattern) > -1) {
            window.location.href = window.location.href.replace(pattern, '');
        }

        if (window.location.href.indexOf(sso_pattern) > -1) {
            window.location.href = window.location.href.replace(sso_pattern, '');
        }

        if (window.location.href.indexOf(logout_pattern) > -1) {
            window.location.href = window.location.href.replace(logout_pattern, '/?logout=true&');
        }
    }

    function logger(label, message) {
        if (loggerMode === "dev") {
            console.log(label, message);
        }
    }

    /**
    * will receive message from iframe
    */
    function receiveMessage(e) {
        logger("received Event:", e);
        if (!e.origin || !e.source) return;
        if (e.data && e.data.type && urlValidator(e.origin)) {
            if (e.data.type === IframeLogoutRequestType) {
                host = e.origin;
                logout();
            }
        }
        if (e.data && e.data.type === "REFRESH_TOKEN" && e.source === window.parent) {
            renewCookies().then(
                () => e.source.postMessage({ type: "SUCCESS" }, e.origin),
                error => {
                    const signedOut = ['login_required', 'consent_required', 'interaction_required', 'invalid_grant'].includes(error.error)
                        || requiresActivation(error);
                    e.source.postMessage({ type: "FAILURE", signedOut }, e.origin);
                }
            );
        }
    }

    function changeWindowMessage() {
        try {
            if ((!returnAppUrl && !appUrl) || ((returnAppUrl == 'undefined') && (appUrl == 'undefined'))) {

                var hdomain = location.hostname.split('.').reverse()[1];
                var linkurl = "http://" + window.location.host + "/?logout=true&retUrl=http://" + window.location.host;
                if (hdomain) {
                    linkurl = "https://" + window.location.host + "/?logout=true&retUrl=https://" + hdomain + ".com";
                }
                document.getElementById("page-title-heading").innerHTML = "Alert";
                document.getElementById("loading_message_p").innerHTML = "Login/Logout action is not called. Please check return url (retUrl) value in query parameters or <a href=" + linkurl + ">click here</a>";
            } else if (shouldLogout) {
                document.getElementById("loading_message_p").innerHTML = "Wait Logout processing ...";
            } else if (returnAppUrl || appUrl) {
                document.getElementById("loading_message_p").innerHTML = "Wait Login processing ...";
            }
        } catch (err) {
            logger("Error in changing loading message: ", err.message)
        }
    }

    function showLoginError(message, linkUrl) {
        try {
            document.getElementById("page-title-heading").innerText = "Alert";
            var messageElement = document.createElement("textarea");
            messageElement.innerHTML = message;
            document.getElementById("loading_message_p").innerHTML = messageElement.value + " <a href=" + linkUrl + ">click here</a>";
        } catch (err) {
            logError("Error in changing loading message", getAuthErrorContext({ errorObject: err }))
        }
    }

    function setDomainCookie(cname, cvalue, expiryDate) {
      if (expiryDate == null) {
        expiryDate = new Date();
        expiryDate.setHours(expiryDate.getHours() + 12);
      }
      document.cookie =
        cname +
        "=" +
        cvalue +
        getHostDomain() +
        "; expires=" +
        expiryDate.toUTCString() +
        "; Secure; SameSite=Lax; path=/";
    }

    function clearCookie(name) {
      document.cookie =
        name +
        "=" +
        getHostDomain() +
        "; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;";
    }

    function handleSpecificReturnUrl(value, param) {
        try {
            let hostdomain = "";
            if (location.hostname !== 'localhost') {
                hostdomain = "." + location.hostname.split('.').reverse()[1] +
                    "." + location.hostname.split('.').reverse()[0];
            }
            const prefixArray = ['apps', 'software'];
            if (hostdomain && value) {
                for (let i = 0; i < prefixArray.length; i++) {
                    if (value.indexOf(prefixArray[i] + hostdomain) > -1) {
                        const queryParam = window.location.search.substr(1);
                        if (queryParam) {
                            const indx = queryParam.indexOf(param);
                            if (indx > -1) {
                                //assuming queryParam value like retUrl=xxxxxx
                                const result = queryParam.substring(indx + param.length + 1);
                                // verify broken url : https://abc.com/&utm=abc
                                logger('handleSpecificReturnUrl: match query result', result);
                                if (result.indexOf('&') > -1 && result.indexOf('?') === -1) {
                                        return value;
                                }
                                return encodeURIComponent(decodeURIComponent(result));
                            } else {
                                return value;
                            }
                        } else {
                            return value;
                        }
                    }
                }
                return value;
            }
            return value;
        } catch (e) {
            logger('Issue while handling specific query param function', e.message);
            return value;
        }
    };

    function hookRedirect(redirect_url) {
        if (redirect_url && (redirect_url.indexOf(discord_pattern) > -1)) {
            try {
              var newUrl = new URL(redirect_url);
               newUrl.searchParams.append(
                "token",
                getCookie(tcJWTCookie)
              );
              window.location = newUrl.href;
            } catch (e) {
              logger("Error in redirecting to discord", e.message);
              window.location = redirect_url;
            }
          } else {
            window.location.replace(decodeURIComponent(redirect_url));
          }
    }

    // execute    
    init();
};
