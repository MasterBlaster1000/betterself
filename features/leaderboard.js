export default ({ van, tags: { table, thead, tbody, tr, th, td, small }, db, on }) => {
  const rows = van.state([]);
  const load = async () => {
    rows.val = await db.query(`
      SELECT e.author, SUM(json_extract(e.payload, '$.delta')) AS score, COUNT(DISTINCT w.author) AS witnesses
      FROM events e LEFT JOIN events w ON w.kind='witness' AND w.ref=e.id
      WHERE e.kind='proof' AND e.sig != ''
      GROUP BY e.author HAVING witnesses >= 1 ORDER BY score DESC
    `);
  };
  load();
  const off = on("mesh:event", (e) => (e.kind === "proof" || e.kind === "witness") && load());
  return {
    id: "leaderboard",
    tab: {
      label: "Leaderboard",
      view: () => rows.val.length
        ? table(thead(tr(th("Member"), th("Verified Score"), th("Witnesses"))),
            tbody(rows.val.map((r) => tr(td(r.author.slice(0, 8)), td(r.score), td(r.witnesses)))))
        : small("No witness-verified challenge proofs yet.")
    },
    dispose: off
  };
};
