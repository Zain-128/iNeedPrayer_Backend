import crypto from "crypto";
import jwt from "jsonwebtoken";
import { User } from "../models/user.model.js";
import {
  JWT_SECRET,
  JWT_REFRESH_SECRET,
  JWT_ACCESS_EXPIRES_IN,
  JWT_REFRESH_EXPIRES_IN,
  isSmtpConfigured,
} from "../contants.js";
import { queueEmail, sendEmail } from "./email/mailer.js";
import { passwordChangedEmail, passwordResetCodeEmail } from "./email/templates.js";
import { getIo } from "../socket/ioSingleton.js";

const RESET_CODE_TTL_MINUTES = 15;
/** Minimum gap between two reset emails to the same account. */
const RESET_RESEND_COOLDOWN_MS = 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;

function hashResetCode(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

export interface RegisterInput {
  email: string;
  password: string;
  name: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResult {
  user: {
    _id: string;
    email: string;
    name: string;
    createdAt: Date;
  };
  token: string;
}

export type SocialLoginInput = {
  email: string;
  socialLoginProvider: string;
  socialLoginId: string;
  name: string;
  profilePicture?: string | null;
};

export type SocialAuthResult = {
  user: {
    _id: string;
    email: string;
    name: string;
    avatar?: string;
    createdAt: Date;
  };
  accessToken: string;
  refreshToken: string;
  /** Same as accessToken — for clients expecting `token`. */
  token: string;
};

const SOCIAL_PROVIDERS = ["google", "apple", "facebook", "twitter"] as const;

function signAccessToken(userId: string): string {
  return jwt.sign(
    { userId, typ: "access" },
    JWT_SECRET as jwt.Secret,
    { expiresIn: JWT_ACCESS_EXPIRES_IN } as jwt.SignOptions
  );
}

function signRefreshToken(userId: string): string {
  return jwt.sign(
    { userId, typ: "refresh" },
    JWT_REFRESH_SECRET as jwt.Secret,
    { expiresIn: JWT_REFRESH_EXPIRES_IN } as jwt.SignOptions
  );
}

function randomPassword(): string {
  return crypto.randomBytes(18).toString("base64url").slice(0, 24);
}

function mapUser(u: {
  _id: { toString(): string };
  email: string;
  name: string;
  createdAt: Date;
  avatar?: string;
}) {
  return {
    _id: u._id.toString(),
    email: u.email,
    name: u.name,
    createdAt: u.createdAt,
  };
}

function emitUserCreated(user: {
  _id: { toString(): string };
  name: string;
  email: string;
  avatar?: string;
  role?: string;
  status?: string;
  createdAt: Date;
}) {
  try {
    const io = getIo();
    if (io) {
      io.emit("user:created", {
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          avatar: user.avatar || "",
          role: user.role || "user",
          status: user.status || "active",
          createdAt: user.createdAt,
        },
      });
    }
  } catch (err) {
    console.error("[socket] user:created emit error:", err);
  }
}

export const register = async (input: RegisterInput): Promise<AuthResult> => {
  const existing = await User.findOne({ email: input.email.toLowerCase() });
  if (existing) {
    const err = new Error("User already exists with this email");
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }
  const user = await User.create({
    email: input.email.toLowerCase(),
    password: input.password,
    name: input.name,
  });
  const token = signAccessToken(user._id.toString());

  const { ensureUserWallet } = await import("./wallet.service.js");
  void ensureUserWallet(user._id.toString());

  emitUserCreated(user);

  const { recordAdminActivity } = await import(
    "./admin/adminActivity.service.js"
  );
  void recordAdminActivity({
    type: "user_registered",
    title: "New user registered",
    message: `${user.name} joined the platform`,
    refType: "user",
    refId: user._id.toString(),
    actorId: user._id.toString(),
  });

  return {
    user: mapUser(user),
    token,
  };
};

function assertNotBlocked(user: { status?: string; deletedAt?: Date | null }) {
  if (user.deletedAt) {
    const err = new Error("Account has been deleted");
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
  if (user.status === "blocked") {
    const err = new Error("Account is blocked");
    (err as Error & { statusCode?: number; code?: string }).statusCode = 403;
    (err as Error & { code?: string }).code = "ACCOUNT_BLOCKED";
    throw err;
  }
}

export const login = async (input: LoginInput): Promise<AuthResult> => {
  const user = await User.findOne({ email: input.email.toLowerCase() }).select(
    "+password"
  );
  if (!user) {
    const err = new Error("Invalid email or password");
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }
  const match = await user.comparePassword(input.password);
  if (!match) {
    const err = new Error("Invalid email or password");
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }
  assertNotBlocked(user);
  const token = signAccessToken(user._id.toString());
  return {
    user: mapUser(user),
    token,
  };
};

export const socialLogin = async (
  input: SocialLoginInput
): Promise<SocialAuthResult> => {
  const email = input.email?.toLowerCase().trim();
  const name = input.name?.trim();
  const socialLoginId = String(input.socialLoginId ?? "").trim();
  let provider = String(input.socialLoginProvider ?? "").toLowerCase().trim();

  if (provider === "x") {
    provider = "twitter";
  }

  if (!email || !name || !socialLoginId || !provider) {
    const err = new Error(
      "Please provide email, name, socialLoginProvider, and socialLoginId"
    );
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!EMAIL_REGEX.test(email)) {
    const err = new Error("Please provide a valid email address");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const allowedProviders = ["google", "apple", "facebook", "twitter"];
  if (!allowedProviders.includes(provider)) {
    const err = new Error(
      `socialLoginProvider must be one of: ${SOCIAL_PROVIDERS.join(", ")}, x`
    );
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  let user = await User.findOne({
    socialLoginProvider: provider,
    socialLoginId,
  });

  if (user) {
    let modified = false;
    if (user.email !== email) {
      const emailOwner = await User.findOne({ email });
      if (emailOwner && emailOwner._id.toString() !== user._id.toString()) {
        const err = new Error("Email is already associated with another account");
        (err as Error & { statusCode?: number }).statusCode = 400;
        throw err;
      }
      user.email = email;
      modified = true;
    }
    if (input.profilePicture?.trim() && !user.avatar) {
      user.avatar = input.profilePicture.trim();
      modified = true;
    }
    if (modified) {
      await user.save();
    }
  } else {
    // Check if account already exists with this email
    user = await User.findOne({ email });

    if (user) {
      // Securely link existing account to this social provider identity
      user.socialLoginProvider = provider;
      user.socialLoginId = socialLoginId;
      if (input.profilePicture?.trim() && !user.avatar) {
        user.avatar = input.profilePicture.trim();
      }
      await user.save();
    } else {
      // Create new user
      user = await User.create({
        email,
        password: randomPassword(),
        name,
        avatar: input.profilePicture?.trim() || "",
        socialLoginProvider: provider,
        socialLoginId,
      });

      const { ensureUserWallet } = await import("./wallet.service.js");
      void ensureUserWallet(user._id.toString());

      emitUserCreated(user);

      const { recordAdminActivity } = await import(
        "./admin/adminActivity.service.js"
      );
      void recordAdminActivity({
        type: "user_registered",
        title: "New user registered",
        message: `${user.name} joined via ${provider}`,
        refType: "user",
        refId: user._id.toString(),
        actorId: user._id.toString(),
        meta: { provider },
      });
    }
  }

  assertNotBlocked(user);

  const accessToken = signAccessToken(user._id.toString());
  const refreshToken = signRefreshToken(user._id.toString());

  return {
    user: {
      _id: user._id.toString(),
      email: user.email,
      name: user.name,
      avatar: user.avatar,
      createdAt: user.createdAt,
    },
    accessToken,
    refreshToken,
    token: accessToken,
  };
};

export const getMe = async (userId: string) => {
  const user = await User.findById(userId);
  if (!user) {
    const err = new Error("User not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  assertNotBlocked(user);
  return user;
};

const FORGOT_PASSWORD_MESSAGE =
  "If this email is registered, a password reset code has been sent to it.";

export const forgotPassword = async (
  email: string
): Promise<{ message: string }> => {
  const normalizedEmail = email.toLowerCase().trim();

  if (!isSmtpConfigured()) {
    console.error("[auth] SMTP not configured; password reset is unavailable");
    const err = new Error("Password reset is temporarily unavailable. Please try again later.");
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }

  const user = await User.findOne({ email: normalizedEmail }).select(
    "+passwordResetRequestedAt"
  );
  // Same response either way so the endpoint can't be used to discover accounts.
  if (!user || (user as { deletedAt?: Date | null }).deletedAt) {
    console.log(`[auth] Password reset requested for unknown email ${normalizedEmail}`);
    return { message: FORGOT_PASSWORD_MESSAGE };
  }

  const lastRequested = user.passwordResetRequestedAt?.getTime() ?? 0;
  if (Date.now() - lastRequested < RESET_RESEND_COOLDOWN_MS) {
    const waitSeconds = Math.max(
      1,
      Math.ceil((RESET_RESEND_COOLDOWN_MS - (Date.now() - lastRequested)) / 1000)
    );
    console.log(`[auth] Password reset for ${normalizedEmail} throttled (${waitSeconds}s left)`);
    const err = new Error(`Please wait ${waitSeconds}s before requesting another reset code.`);
    (err as Error & { statusCode?: number }).statusCode = 429;
    throw err;
  }

  const code = crypto.randomInt(0, 10_000).toString().padStart(4, "0");
  user.passwordResetCodeHash = hashResetCode(code);
  user.passwordResetExpiresAt = new Date(Date.now() + RESET_CODE_TTL_MINUTES * 60 * 1000);
  user.passwordResetRequestedAt = new Date();
  user.passwordResetAttempts = 0;
  await user.save();

  // The code itself must never reach the logs or the response.
  try {
    const sent = await sendEmail(
      user.email,
      passwordResetCodeEmail({ name: user.name, code, minutes: RESET_CODE_TTL_MINUTES })
    );
    if (!sent) console.error(`[auth] Reset email send failed for user ${user._id}`);
  } catch (err) {
    console.error(`[auth] Error sending reset email for user ${user._id}:`, err);
  }

  return { message: FORGOT_PASSWORD_MESSAGE };
};

/**
 * Throws unless `code` is the live reset code of this account. Every try is
 * counted before comparing, so parallel guesses cannot get past the limit.
 */
async function checkResetCode(email: string, code: string) {
  const fail = (message: string, statusCode: number) => {
    const err = new Error(message);
    (err as Error & { statusCode?: number }).statusCode = statusCode;
    return err;
  };

  const normalizedEmail = String(email).toLowerCase().trim();
  const select =
    "+password +passwordResetCodeHash +passwordResetExpiresAt +passwordResetAttempts";

  const user = await User.findOneAndUpdate(
    {
      email: normalizedEmail,
      passwordResetCodeHash: { $type: "string" },
      passwordResetExpiresAt: { $gt: new Date() },
      passwordResetAttempts: { $lt: RESET_MAX_ATTEMPTS },
    },
    { $inc: { passwordResetAttempts: 1 } },
    { new: true }
  ).select(select);

  if (!user) {
    const existing = await User.findOne({ email: normalizedEmail }).select(select);
    if ((existing?.passwordResetAttempts ?? 0) >= RESET_MAX_ATTEMPTS) {
      throw fail("Too many incorrect attempts. Please request a new code.", 429);
    }
    throw fail("Invalid or expired reset code", 400);
  }

  const given = Buffer.from(hashResetCode(String(code).trim()));
  const stored = Buffer.from(user.passwordResetCodeHash ?? "");
  if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) {
    throw fail("Invalid or expired reset code", 400);
  }

  return user;
}

/** Checks a code without using it up, for the screen before the new password. */
export const verifyResetCode = async (email: string, code: string): Promise<void> => {
  const user = await checkResetCode(email, code);

  // A correct code is not a failed try.
  await User.updateOne({ _id: user._id }, { $set: { passwordResetAttempts: 0 } });
};

export const resetPassword = async (
  email: string,
  code: string,
  newPassword: string
): Promise<void> => {
  if (!email || !code || !newPassword) {
    const err = new Error("Please provide email, code, and password");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }
  if (newPassword.length < 6) {
    const err = new Error("Password must be at least 6 characters");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const user = await checkResetCode(email, code);

  user.password = newPassword;
  user.passwordResetCodeHash = null;
  user.passwordResetExpiresAt = null;
  user.passwordResetAttempts = 0;
  await user.save();

  queueEmail(user.email, passwordChangedEmail(user.name));
};

export const deleteAccount = async (userId: string): Promise<{ message: string }> => {
  const user = await User.findById(userId);
  if (!user) {
    const err = new Error("User not found");
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  if (user.deletedAt) {
    const err = new Error("Account is already deleted");
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  user.deletedAt = new Date();
  user.status = "inactive";
  await user.save();

  const { recordAdminActivity } = await import(
    "./admin/adminActivity.service.js"
  );
  void recordAdminActivity({
    type: "user_deleted" as any,
    title: "User deleted account",
    message: `${user.name} soft-deleted their account`,
    refType: "user",
    refId: userId,
    actorId: userId,
  });

  return { message: "Account deleted successfully" };
};
