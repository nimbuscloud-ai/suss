export const billingResolvers = {
  Query: {
    invoice: (_parent: unknown, args: { id: string }) => `invoice:${args.id}`,
  },
};
