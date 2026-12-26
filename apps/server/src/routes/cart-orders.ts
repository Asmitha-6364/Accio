import {
  addCartItemForUser,
  cancelOrderForUser,
  CartItemInputSchema,
  clearCartForUser,
  getCartForUser,
  getOrderForUser,
  listOrdersForUser,
  removeCartItemForUser,
  updateCartItemForUser,
  UpdateCartItemQuantitySchema,
  type DbClient,
} from "@twiggy/core";
import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import {
  createRequireAuth,
  getAuth,
  type AuthenticatedRequest,
} from "../middleware/auth.js";

const CancelBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export function createCartOrdersRouter(
  db: DbClient,
  now: () => Date = () => new Date(),
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db, now);

  router.get(
    "/cart",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const cart = await getCartForUser(db, getAuth(req).user.id);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cart/items",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const input = CartItemInputSchema.parse(req.body);
        const cart = await addCartItemForUser(db, getAuth(req).user.id, input);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    "/cart/items/:dishId",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const dishId = req.params.dishId;
        if (!dishId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing dishId" } });
          return;
        }
        const input = UpdateCartItemQuantitySchema.parse(req.body);
        const cart = await updateCartItemForUser(db, getAuth(req).user.id, dishId, input);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/cart/items/:dishId",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const dishId = req.params.dishId;
        if (!dishId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing dishId" } });
          return;
        }
        const cart = await removeCartItemForUser(db, getAuth(req).user.id, dishId);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/cart",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const cart = await clearCartForUser(db, getAuth(req).user.id);
        res.status(200).json({ cart });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/orders",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orders = await listOrdersForUser(db, getAuth(req).user.id);
        res.status(200).json({ orders });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/orders/:id",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orderId = req.params.id;
        if (!orderId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing order id" } });
          return;
        }
        const order = await getOrderForUser(db, getAuth(req).user.id, orderId);
        res.status(200).json({ order });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/orders/:id/cancel",
    requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const orderId = req.params.id;
        if (!orderId) {
          res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Missing order id" } });
          return;
        }
        const body = CancelBodySchema.parse(req.body ?? {});
        const order = await cancelOrderForUser(
          db,
          getAuth(req).user.id,
          orderId,
          body.reason,
          now(),
        );
        res.status(200).json({ order });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
