import { Response } from "express";
import { AuthRequest } from "../middleware/auth.middleware.js";
import * as adminAuth from "../services/admin/adminAuth.service.js";
import * as adminDashboard from "../services/admin/adminDashboard.service.js";
import * as adminUsers from "../services/admin/adminUsers.service.js";
import * as adminChurches from "../services/admin/adminChurches.service.js";
import * as adminGroups from "../services/admin/adminGroups.service.js";
import * as adminContent from "../services/admin/adminContent.service.js";
import * as adminComments from "../services/admin/adminComments.service.js";
import * as adminReports from "../services/admin/adminReports.service.js";
import * as adminNotifications from "../services/admin/adminNotifications.service.js";
import * as adminMonetization from "../services/admin/adminMonetization.service.js";
import * as adminEmailCampaigns from "../services/admin/adminEmailCampaigns.service.js";
import * as adminAnnouncements from "../services/admin/adminAnnouncements.service.js";
import * as adminEvents from "../services/admin/adminEvents.service.js";
import * as adminPush from "../services/admin/adminPush.service.js";
import * as adminSettings from "../services/admin/adminSettings.service.js";
import * as adminSearch from "../services/admin/adminSearch.service.js";
import * as coinPackages from "../services/coinPackages.service.js";
import * as adminWallet from "../services/admin/adminWallet.service.js";
import * as website from "../services/website.service.js";
import { paramStr } from "../utils/routeParams.js";

function handle(res: Response, err: unknown) {
  const e = err as Error & { statusCode?: number };
  return res.status(e.statusCode ?? 500).json({ message: e.message });
}

function q(req: AuthRequest) {
  return req.query as Record<string, unknown>;
}

// ── Auth ──────────────────────────────────────────────
export const login = async (req: AuthRequest, res: Response) => {
  try {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      return res.status(400).json({ message: "email and password required" });
    }
    const result = await adminAuth.adminLogin(String(email), String(password));
    return res.json(result);
  } catch (err) {
    return handle(res, err);
  }
};

export const me = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    const admin = await adminAuth.getAdminMe(req.userId);
    return res.json({ admin });
  } catch (err) {
    return handle(res, err);
  }
};

export const promote = async (req: AuthRequest, res: Response) => {
  try {
    const secret = process.env.ADMIN_PROMOTE_SECRET;
    if (!secret || req.headers["x-admin-secret"] !== secret) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const { email } = req.body ?? {};
    if (!email) return res.status(400).json({ message: "email required" });
    const admin = await adminAuth.promoteToAdmin(String(email));
    return res.json({ admin });
  } catch (err) {
    return handle(res, err);
  }
};

export const logout = async (_req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminAuth.adminLogout());
  } catch (err) {
    return handle(res, err);
  }
};

export const forgotPassword = async (req: AuthRequest, res: Response) => {
  try {
    const { email } = req.body ?? {};
    if (!email || typeof email !== "string") {
      return res.status(400).json({ message: "email is required" });
    }
    return res.json(await adminAuth.adminForgotPassword(email));
  } catch (err) {
    return handle(res, err);
  }
};

export const resetPassword = async (req: AuthRequest, res: Response) => {
  try {
    const { email, code, password } = req.body ?? {};
    if (!email || code === undefined || code === null || !password) {
      return res
        .status(400)
        .json({ message: "email, code, and password are required" });
    }
    return res.json(
      await adminAuth.adminResetPassword(
        String(email),
        String(code),
        String(password)
      )
    );
  } catch (err) {
    return handle(res, err);
  }
};

// ── Dashboard ─────────────────────────────────────────
export const metrics = async (_req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminDashboard.getDashboardMetrics());
  } catch (err) {
    return handle(res, err);
  }
};

export const prayerActivity = async (req: AuthRequest, res: Response) => {
  try {
    const year = req.query.year ? Number(req.query.year) : undefined;
    return res.json(await adminDashboard.getPrayerActivity(year));
  } catch (err) {
    return handle(res, err);
  }
};

export const demographics = async (_req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminDashboard.getDemographics());
  } catch (err) {
    return handle(res, err);
  }
};

export const revenueTarget = async (_req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminDashboard.getRevenueTarget());
  } catch (err) {
    return handle(res, err);
  }
};

export const statistics = async (req: AuthRequest, res: Response) => {
  try {
    const year = req.query.year ? Number(req.query.year) : undefined;
    return res.json(await adminDashboard.getStatistics(year));
  } catch (err) {
    return handle(res, err);
  }
};

export const recentSubscriptions = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminDashboard.getRecentSubscriptions({
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        plan: typeof req.query.plan === "string" ? req.query.plan : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      })
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const home = async (req: AuthRequest, res: Response) => {
  try {
    const year = req.query.year ? Number(req.query.year) : undefined;
    return res.json(await adminDashboard.getHomeDashboard(year));
  } catch (err) {
    return handle(res, err);
  }
};

export const recentActivity = async (req: AuthRequest, res: Response) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 10;
    return res.json(await adminDashboard.getRecentActivity(limit));
  } catch (err) {
    return handle(res, err);
  }
};

export const analytics = async (req: AuthRequest, res: Response) => {
  try {
    const range = req.query.range === "week" ? "week" : "month";
    return res.json(await adminDashboard.getAnalyticsOverview(range));
  } catch (err) {
    return handle(res, err);
  }
};

// ── Users ─────────────────────────────────────────────
export const listUsers = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminUsers.listUsers(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const searchUsers = async (req: AuthRequest, res: Response) => {
  try {
    const search = typeof req.query.q === "string" ? req.query.q : "";
    if (!search.trim()) return res.json({ users: [] });
    return res.json({ users: await adminUsers.searchUsers(search) });
  } catch (err) {
    return handle(res, err);
  }
};

export const getUser = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({ user: await adminUsers.getUser(paramStr(req.params.id)) });
  } catch (err) {
    return handle(res, err);
  }
};

export const updateUser = async (req: AuthRequest, res: Response) => {
  try {
    const user = await adminUsers.updateUser(paramStr(req.params.id), req.body ?? {});
    return res.json({ user });
  } catch (err) {
    return handle(res, err);
  }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminUsers.deleteUser(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const blockUser = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminUsers.blockUser(paramStr(req.params.id), req.body?.reason)
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const unblockUser = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminUsers.unblockUser(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const listBlockedUsers = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminUsers.listBlockedUsers(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

// ── Churches ──────────────────────────────────────────
export const listChurches = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminChurches.listChurches(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getChurch = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({
      church: await adminChurches.getChurch(paramStr(req.params.id)),
    });
  } catch (err) {
    return handle(res, err);
  }
};

export const createChurch = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    const church = await adminChurches.createChurch(req.body ?? {}, req.userId);
    return res.status(201).json({ church });
  } catch (err) {
    return handle(res, err);
  }
};

export const updateChurch = async (req: AuthRequest, res: Response) => {
  try {
    const church = await adminChurches.updateChurch(
      paramStr(req.params.id),
      req.body ?? {}
    );
    return res.json({ church });
  } catch (err) {
    return handle(res, err);
  }
};

export const deleteChurch = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminChurches.deleteChurch(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const approveChurch = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminChurches.setChurchStatus(paramStr(req.params.id), "Approved")
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const suspendChurch = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminChurches.setChurchStatus(paramStr(req.params.id), "Suspended")
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const unsuspendChurch = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminChurches.setChurchStatus(paramStr(req.params.id), "Approved")
    );
  } catch (err) {
    return handle(res, err);
  }
};

// ── Groups ────────────────────────────────────────────
export const listGroups = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminGroups.listGroups(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getGroup = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({ group: await adminGroups.getGroup(paramStr(req.params.id)) });
  } catch (err) {
    return handle(res, err);
  }
};

export const createGroup = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    const group = await adminGroups.createGroup(req.body ?? {}, req.userId);
    return res.status(201).json({ group });
  } catch (err) {
    return handle(res, err);
  }
};

export const updateGroup = async (req: AuthRequest, res: Response) => {
  try {
    const group = await adminGroups.updateGroup(
      paramStr(req.params.id),
      req.body ?? {}
    );
    return res.json({ group });
  } catch (err) {
    return handle(res, err);
  }
};

export const deleteGroup = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminGroups.deleteGroup(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const suspendGroup = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminGroups.setGroupStatus(paramStr(req.params.id), "Suspended")
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const unsuspendGroup = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminGroups.setGroupStatus(paramStr(req.params.id), "Active")
    );
  } catch (err) {
    return handle(res, err);
  }
};

// ── Content ───────────────────────────────────────────
export const listContent = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminContent.listContent(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getContent = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({
      content: await adminContent.getContent(paramStr(req.params.id)),
    });
  } catch (err) {
    return handle(res, err);
  }
};

export const updateContent = async (req: AuthRequest, res: Response) => {
  try {
    const status = req.body?.status;
    if (status !== "Published" && status !== "Reported" && status !== "Hidden") {
      return res.status(400).json({ message: "Invalid status" });
    }
    return res.json(
      await adminContent.updateContentStatus(paramStr(req.params.id), status)
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const deleteContent = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminContent.deleteContent(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const listPrayerRequests = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminContent.listPrayerRequests(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const listPraises = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminContent.listPraises(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const listLiveStreams = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminContent.listLiveStreams(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getLiveStream = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({
      stream: await adminContent.getLiveStream(paramStr(req.params.id)),
    });
  } catch (err) {
    return handle(res, err);
  }
};

export const endLiveStream = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    return res.json(
      await adminContent.endLiveStream(paramStr(req.params.id), req.userId)
    );
  } catch (err) {
    return handle(res, err);
  }
};

// ── Reports ───────────────────────────────────────────
export const listReports = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminReports.listReports(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getReport = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({
      report: await adminReports.getReport(paramStr(req.params.id)),
    });
  } catch (err) {
    return handle(res, err);
  }
};

export const resolveReport = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    return res.json({
      report: await adminReports.resolveReport(
        paramStr(req.params.id),
        req.userId,
        req.body?.note
      ),
    });
  } catch (err) {
    return handle(res, err);
  }
};

export const dismissReport = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    return res.json({
      report: await adminReports.dismissReport(
        paramStr(req.params.id),
        req.userId,
        req.body?.note
      ),
    });
  } catch (err) {
    return handle(res, err);
  }
};

export const suspendReportContent = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
    return res.json({
      report: await adminReports.suspendReportedContent(
        paramStr(req.params.id),
        req.userId,
        req.body?.note
      ),
    });
  } catch (err) {
    return handle(res, err);
  }
};

// ── Notifications ─────────────────────────────────────
export const listNotifications = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminNotifications.listAdminNotifications(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const broadcastNotification = async (req: AuthRequest, res: Response) => {
  try {
    return res.status(201).json(
      await adminNotifications.broadcastNotification(req.body ?? {}, req.userId)
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const deleteNotification = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminNotifications.deleteAdminNotification(paramStr(req.params.id))
    );
  } catch (err) {
    return handle(res, err);
  }
};

// ── Monetization: Subscription Plans ────────────────
export const listSubscriptionPlans = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminMonetization.listSubscriptionPlans(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getSubscriptionPlan = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminMonetization.getSubscriptionPlan(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const createSubscriptionPlan = async (req: AuthRequest, res: Response) => {
  try {
    return res.status(201).json(await adminMonetization.createSubscriptionPlan(req.body ?? {}));
  } catch (err) {
    return handle(res, err);
  }
};

export const updateSubscriptionPlan = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminMonetization.updateSubscriptionPlan(paramStr(req.params.id), req.body ?? {})
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const deleteSubscriptionPlan = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminMonetization.deleteSubscriptionPlan(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

// ── Monetization: Subscriptions & Subscribers ────────
export const listSubscriptions = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminMonetization.listSubscriptions(q(req)));
  } catch (err) {
    return handle(res, err);
  }
};

export const getSubscription = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminMonetization.getSubscription(paramStr(req.params.id)));
  } catch (err) {
    return handle(res, err);
  }
};

export const createSubscription = async (req: AuthRequest, res: Response) => {
  try {
    return res.status(201).json(await adminMonetization.createSubscription(req.body ?? {}));
  } catch (err) {
    return handle(res, err);
  }
};

export const updateSubscription = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminMonetization.updateSubscription(paramStr(req.params.id), req.body ?? {})
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const cancelSubscription = async (req: AuthRequest, res: Response) => {
  try {
    return res.json(
      await adminMonetization.cancelSubscriptionAdmin(paramStr(req.params.id))
    );
  } catch (err) {
    return handle(res, err);
  }
};

export const subscriptionStats = async (_req: AuthRequest, res: Response) => {
  try {
    return res.json(await adminMonetization.getSubscriptionStats());
  } catch (err) {
    return handle(res, err);
  }
};

// ── Monetization: Donations, wallet, withdrawals, ledger ──
type AdminAction = (req: AuthRequest) => Promise<unknown>;

const respond =
  (action: AdminAction, status = 200) =>
  async (req: AuthRequest, res: Response) => {
    try {
      return res.status(status).json(await action(req));
    } catch (err) {
      return handle(res, err);
    }
  };

const idOf = (req: AuthRequest) => paramStr(req.params.id);

export const listDonations = respond((req) => adminMonetization.listDonations(q(req)));
export const getDonation = respond((req) => adminMonetization.getDonation(idOf(req)));
export const createDonation = respond(
  (req) => adminMonetization.createDonation(req.body ?? {}),
  201
);

export const walletSummary = respond(() => adminMonetization.getWalletSummary());
export const listWalletTransactions = respond((req) =>
  adminMonetization.listWalletTransactions(q(req))
);

export const listWithdrawals = respond((req) => adminMonetization.listWithdrawals(q(req)));
export const getWithdrawal = respond((req) => adminMonetization.getWithdrawal(idOf(req)));
export const createWithdrawal = respond(
  (req) => adminMonetization.createWithdrawal(req.body ?? {}),
  201
);
export const approveWithdrawal = respond((req) =>
  adminMonetization.approveWithdrawal(idOf(req), req.userId)
);
export const rejectWithdrawal = respond((req) =>
  adminMonetization.rejectWithdrawal(idOf(req), req.body ?? {}, req.userId)
);

export const listTransactions = respond((req) => adminMonetization.listTransactions(q(req)));
export const getTransaction = respond((req) => adminMonetization.getTransaction(idOf(req)));

export const updateSubscriptionPlanPrice = respond((req) =>
  adminMonetization.updatePlanPrice(idOf(req), req.body ?? {})
);


export const deleteLiveRecording = respond((req) => adminContent.deleteLiveRecording(idOf(req)));

// ── Coin packages and purchases ──
export const listCoinPackages = respond(() => coinPackages.listCoinPackages());
export const createCoinPackage = respond(
  (req) => coinPackages.createCoinPackage(req.body ?? {}),
  201
);
export const updateCoinPackage = respond((req) =>
  coinPackages.updateCoinPackage(idOf(req), req.body ?? {})
);
export const listCoinPurchases = respond((req) => coinPackages.listCoinPurchases(q(req)));

// ── Church staff and wallets, group wallet ──
export const listChurchStaff = respond((req) => adminWallet.churchStaff(idOf(req)));
export const getChurchWallet = respond((req) => adminWallet.churchWallet(idOf(req)));
export const getGroupWallet = respond((req) => adminWallet.groupWallet(idOf(req)));

export const deleteSubscription = respond((req) =>
  adminMonetization.deleteSubscription(idOf(req))
);

// ── Top-bar activity feed ──
export const listActivityNotifications = respond((req) =>
  adminNotifications.listActivityNotifications(q(req), String(req.userId))
);
export const markActivityRead = respond((req) =>
  adminNotifications.markActivityRead(idOf(req), String(req.userId))
);
export const markAllActivitiesRead = respond((req) =>
  adminNotifications.markAllActivitiesRead(String(req.userId))
);

// ── Global search ──
export const globalSearch = respond((req) =>
  adminSearch.globalSearch(String(req.query.q ?? ""), Number(req.query.limit) || 5)
);

// ── Website forms ──
export const listWebsiteContacts = respond((req) => website.listContacts(q(req)));
export const listWebsiteSubscribers = respond((req) => website.listSubscribers(q(req)));
export const removeWebsiteSubscriber = respond((req) => website.removeSubscriber(idOf(req)));

// ── Email campaigns ──
export const listEmailCampaigns = respond((req) => adminEmailCampaigns.listEmailCampaigns(q(req)));
export const getEmailCampaign = respond((req) => adminEmailCampaigns.getEmailCampaign(idOf(req)));
export const createEmailCampaign = respond(
  (req) => adminEmailCampaigns.createEmailCampaign(req.body ?? {}, req.userId),
  201
);
export const updateEmailCampaign = respond((req) =>
  adminEmailCampaigns.updateEmailCampaign(idOf(req), req.body ?? {})
);
export const deleteEmailCampaign = respond((req) => adminEmailCampaigns.deleteEmailCampaign(idOf(req)));
export const sendEmailCampaign = respond((req) => adminEmailCampaigns.sendEmailCampaign(idOf(req)));

// ── Announcements ──
export const listAnnouncements = respond((req) => adminAnnouncements.listAnnouncements(q(req)));
export const getAnnouncement = respond((req) => adminAnnouncements.getAnnouncement(idOf(req)));
export const createAnnouncement = respond(
  (req) => adminAnnouncements.createAnnouncement(req.body ?? {}, req.userId),
  201
);
export const updateAnnouncement = respond((req) =>
  adminAnnouncements.updateAnnouncement(idOf(req), req.body ?? {})
);
export const deleteAnnouncement = respond((req) => adminAnnouncements.deleteAnnouncement(idOf(req)));
export const publishAnnouncement = respond((req) => adminAnnouncements.publishAnnouncement(idOf(req)));
export const archiveAnnouncement = respond((req) => adminAnnouncements.archiveAnnouncement(idOf(req)));

// ── Events ──
export const listEvents = respond((req) => adminEvents.listEvents(q(req)));
export const getEvent = respond((req) => adminEvents.getEvent(idOf(req)));
export const createEvent = respond(
  (req) => adminEvents.createEvent(req.body ?? {}),
  201
);
export const updateEvent = respond((req) =>
  adminEvents.updateEvent(idOf(req), req.body ?? {})
);
export const deleteEvent = respond((req) => adminEvents.deleteEvent(idOf(req)));
export const listEventRsvps = respond((req) => adminEvents.listEventRsvps(idOf(req), q(req)));
export const cancelEvent = respond((req) => adminEvents.cancelEvent(idOf(req)));

// ── Push notifications ──
export const listPushNotifications = respond((req) => adminPush.listPushNotifications(q(req)));
export const getPushNotification = respond((req) => adminPush.getPushNotification(idOf(req)));
export const createPushNotification = respond(
  (req) => adminPush.createPushNotification(req.body ?? {}),
  201
);
export const updatePushNotification = respond((req) =>
  adminPush.updatePushNotification(idOf(req), req.body ?? {})
);
export const deletePushNotification = respond((req) => adminPush.deletePushNotification(idOf(req)));
export const sendPushNotification = respond((req) => adminPush.sendPushNotification(idOf(req)));

// ── Settings ──
export const getSettings = respond((req) =>
  adminSettings.getSettings(
    typeof req.query.category === "string" ? req.query.category : undefined
  )
);
export const updateSettings = respond((req) => {
  const { category, ...updates } = req.body ?? {};
  return adminSettings.updateSettings(
    updates,
    typeof category === "string" ? category : "general",
    req.userId
  );
});
export const getNotificationSettings = respond(() =>
  adminSettings.getNotificationSettings()
);
export const updateNotificationSettings = respond((req) =>
  adminSettings.updateNotificationSettings(req.body ?? {}, req.userId)
);

// ── Comments of all posts ──
export const listComments = respond((req) => adminComments.listComments(q(req)));
export const deleteComment = respond((req) => adminComments.deleteComment(idOf(req)));
