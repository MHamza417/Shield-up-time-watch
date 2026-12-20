import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';

export interface AuthUser { id: number; email: string; role: string }
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: AuthUser } }
}

const TOKEN_TTL = '12h';

export function signToken(u: AuthUser): string {
  const role = u.role === 'admin' ? 'agency_user' : u.role;
  return jwt.sign({ sub: String(u.id), email: u.email, role }, env.JWT_SECRET, {
    expiresIn: TOKEN_TTL, algorithm: 'HS256', issuer: 'shield-uptimewatch',
  });
}

/** Bearer-token auth (frontend and API are on different domains, so no cookies). */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const p = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'shield-uptimewatch' }) as jwt.JwtPayload;
    req.user = { id: Number(p.sub), email: p.email, role: p.role };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session' });
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin' && req.user?.role !== 'agency_user') {
    return res.status(403).json({ error: 'Admin only' });
  }
  next();
}
