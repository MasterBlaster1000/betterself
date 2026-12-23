export default ({ tags: { dialog, header, h3, div, p, code, button }, share, state }) => ({
  id: "invite-qr",
  action: {
    label: "Share Cohort QR",
    run: async () => {
      const link = await share.packLink({ cohort: state.cohortId.val || "cohort-1", key: state.cohortKey.val || "demo-key" });
      const qrBox = div({ style: "max-width:220px;margin:0 auto" });
      qrBox.innerHTML = share.qrSvg(link);
      const dlg = dialog({ closedby: "any" }, header(h3("Zero-Server Cohort Invite")), qrBox, p(code(link.slice(0, 48) + "...")), button({ onclick: () => { navigator.clipboard.writeText(link); dlg.close(); } }, "Copy Link & Close"));
      document.body.append(dlg);
      dlg.addEventListener("close", () => dlg.remove());
      dlg.showModal();
    }
  }
});
