// API clients have no user of their own: records with a `by` owner (organizations,
// projects, environments, assets) must name one. The tests use the CI admin user.
const { PAYLOAD_PUBLIC_SERVER_URL, API_KEY } = process.env;
let owner: Promise<string> | null = null;

export const OwnerId = (): Promise<string> => {
  owner ??= fetch(`${PAYLOAD_PUBLIC_SERVER_URL}/api/users?limit=1&sort=createdAt`, {
    headers: { Authorization: `api-clients API-Key ${API_KEY}` },
  })
    .then((res) => res.json())
    .then((json) => {
      const id = json?.docs?.[0]?.id;
      if (!id) {
        throw new Error("No user to own the test records");
      }
      return String(id);
    });
  return owner;
};
