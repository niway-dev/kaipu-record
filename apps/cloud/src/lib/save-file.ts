/**
 * Starts a download of a signed address. The file name and the "save, do not show" come from the
 * address itself (`Content-Disposition`): a browser ignores `download` on another origin.
 * The address lives in this link for the length of the click and nowhere else.
 */
export function saveFile(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.rel = "noopener noreferrer";
  document.body.append(link);
  link.click();
  link.remove();
}
