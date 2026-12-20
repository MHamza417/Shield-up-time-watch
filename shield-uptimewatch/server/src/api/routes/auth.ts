import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { verifyLogin } from '../../services/users';
import { ah } from '../middleware/errors';
import { requireAuth, signToken } from '../middleware/auth';
import { loginSchema } from '../validation';

export const authRouter = Router();

// Brute-force protection: 10 login attempts per 15 minutes per IP.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});

authRouter.post('/login', loginLimiter, ah(async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await verifyLogin(email, password);
  if (!user) return res.status(401).json({ error: 'Invalid email or password' });
  const u = {
    id: user.id,
    email: user.email,
    role: user.role === 'admin' ? 'agency_user' : user.role,
  };
  res.json({ token: signToken(u), user: u });
}));

authRouter.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));
