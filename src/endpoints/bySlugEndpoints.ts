export const bySlugEndpoints = [
  {
    method: "get",
    path: "/byslug/:slug",
    custom: {
      openapi: {
        summary: "Get a document by its slug",
        parameters: [{ $ref: "#/components/parameters/locale" }],
        responses: {
          "200": {
            description: "The document",
            content: { "application/json": { schema: { type: "object" } } },
          },
          "404": { description: "Not found (plain text)" },
        },
      },
    },
    handler: async function (req, res) {
      const {
        payload,
        params,
        collection: {
          config: { slug: collectionSlug },
        },
      } = req;
      const { slug } = params;
      const { locale } = req.query;
      const result = await payload.find({
        collection: collectionSlug,
        locale,
        where: {
          slug: {
            equals: slug,
          },
        },
      });
      if (!result?.docs?.length) {
        res.status(404).send("Not found");
        return;
      }
      res.json(result.docs[0]);
    },
  },
];
