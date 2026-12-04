// Lee el Excel en un proceso aparte: si un archivo viene armado con mala intención,
// no puede tocar los datos de la app y, si se cuelga, la app lo corta.
self.onmessage = e => {
  try {
    importScripts("xlsx.full.min.js");
    const wb = XLSX.read(e.data, {type: "array", cellDates: true});
    const out = wb.SheetNames.map(n => XLSX.utils.sheet_to_csv(wb.Sheets[n], {FS: ";", blankrows: false, dateNF: "dd/mm/yyyy"})).join("\n");
    self.postMessage({ok: true, text: out});
  } catch (err) {
    self.postMessage({ok: false});
  }
};
