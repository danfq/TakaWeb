import type { APIContext, MiddlewareNext } from "astro"
import { defineMiddleware } from "astro:middleware"
import { ADMIN_USERNAME, bootstrap, getAdmin, hasAdmin } from "@/lib/server/auth/admin"
import { findDevice, touchDevice } from "@/lib/server/auth/device"
import {
  SESSION_COOKIE,
  deleteSessionCookie,
  setSessionCookie,
  validateSession,
} from "@/lib/server/auth/session"
import { clientIp } from "@/lib/server/client"
import { db } from "@/lib/server/db"
import { secure } from "@/lib/server/headers"
import { limits, tooManyRequests } from "@/lib/server/limiter"
import { isClosing, track } from "@/lib/server/shutdown"

// no-op once the boot integration ran, kept as a fallback
bootstrap()

export const onRequest = defineMiddleware(async (context, next) => {
  // shutting down, a restarted server answers instead
  if (isClosing()) {
    return new Response("TakaWeb is restarting, try again shortly", {
      status: 503,
      headers: { "Retry-After": "5", Connection: "close" },
    })
  }

  return secure(await track(() => route(context, next)), context.url)
})

/**
 * resolve the session and send visitors where they may go
 *
 * @param context request context
 * @param next renders the route
 *
 * @returns {Promise<Response>} response
 */
async function route(context: APIContext, next: MiddlewareNext): Promise<Response> {
  context.locals.user = null
  context.locals.session = null

  // devices authenticate with their own token, cookies are never read here
  if (context.url.pathname === "/api/ingest") return next()

  // resolve the session
  const token = context.cookies.get(SESSION_COOKIE)?.value

  if (token) {
    const result = validateSession(token)

    if (result) {
      context.locals.user = result.user
      context.locals.session = result.session

      if (result.renewed) {
        setSessionCookie(context, token, result.session.expiresAt)
      }
    } else {
      deleteSessionCookie(context)
    }
  }

  const { pathname } = context.url

  // apps following the live stats sign in with a read token instead of a cookie
  if (!context.locals.user && pathname === "/api/stream" && context.request.headers.has("authorization")) {
    return reader(context, next)
  }

  // actions guard themselves, healthchecks have no session
  if (pathname.startsWith("/_actions/") || pathname === "/api/health") return next()

  const { user } = context.locals

  // api clients cannot follow a login redirect
  if (pathname.startsWith("/api/")) {
    return user ? next() : new Response(null, { status: 401 })
  }

  // force setup until the admin exists
  if (!hasAdmin()) {
    return pathname === "/setup" ? next() : context.redirect("/setup")
  }

  if (pathname === "/setup") return context.redirect(user ? "/" : "/login")
  if (pathname === "/login") return user ? context.redirect("/") : next()

  return user ? next() : context.redirect("/login")
}

/**
 * the stream for a read token, which can follow the stats and nothing else
 *
 * @param context request context
 * @param next renders the route
 *
 * @returns {Promise<Response>} response
 */
const reader = async (context: APIContext, next: MiddlewareNext): Promise<Response> => {
  const ip = clientIp(context)

  // shares the bridge's budget for unknown tokens
  const blocked = limits.ingestFailures.wait(ip)
  if (blocked) return tooManyRequests(blocked)

  const token = /^Bearer (\S+)$/i.exec(context.request.headers.get("authorization") ?? "")?.[1]
  const device = token ? findDevice(db, token, "read") : null
  const admin = device ? getAdmin() : null

  if (!device || !admin) {
    limits.ingestFailures.hit(ip)
    return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } })
  }

  touchDevice(db, device.id)

  // the token stands in for a session, so stream limits count per device
  context.locals.user = { id: admin.id, username: ADMIN_USERNAME }
  context.locals.session = { id: `device:${device.id}`, userId: admin.id, expiresAt: Number.MAX_SAFE_INTEGER }

  return next()
}
