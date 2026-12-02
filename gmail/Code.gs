var BANCO = 'Banco de Chile'; // o 'Banco de Chile'
var BUSQUEDA = BANCO === 'Banco de Chile'
  ? 'from:bancochile.cl {subject:compra subject:cargo subject:transferencia subject:giro subject:pago subject:traspaso subject:uso} newer_than:400d'
  : '{from:bancoestado subject:BancoEstado} {subject:compra subject:cargo subject:transferencia subject:giro subject:pago subject:traspaso} newer_than:400d';
var BUSQUEDA_DAP = 'from:bancoestado "Plazo" {"Depósito a Plazo" "Deposito a Plazo"} newer_than:400d';

function configurar() {
  Logger.log('Permisos listos. Ahora copia el enlace de la Aplicación web (termina en /exec) y pégalo en la app.');
  probar();
}

function probar() {
  var items = leer_(Date.now() - 7 * 86400000);
  Logger.log(items.length + ' avisos encontrados en los últimos 7 días (compras, traspasos y depósitos a plazo).');
  items.slice(0, 5).forEach(function (x) { Logger.log(JSON.stringify(x)); });
}

function doGet(e) {
  var since = Number((e && e.parameter && e.parameter.since) || 0);
  return json_({ ok: true, items: leer_(since) });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function leer_(since) {
  var q = BUSQUEDA;
  if (since) q += ' after:' + Utilities.formatDate(new Date(since - 2 * 86400000), 'GMT', 'yyyy/MM/dd');
  var out = [], ids = {};
  var threads = [];
  for (var start = 0; start < 1000; start += 100) {
    var page = GmailApp.search(q, start, 100);
    threads = threads.concat(page);
    if (page.length < 100) break;
  }
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (since && m.getDate().getTime() < since - 2 * 86400000) return;
      var it = parsear_(m);
      if (it) { ids[it.id] = 1; out.push(it); }
    });
  });
  var props = PropertiesService.getScriptProperties(), cards = {};
  try { cards = JSON.parse(props.getProperty('CARDS') || '{}'); } catch (e) {}
  out.forEach(function (x) { if (x.card && x.pay) cards[x.card] = x.pay; });
  out.forEach(function (x) { if (x.card && !x.pay && cards[x.card]) x.pay = cards[x.card]; });
  props.setProperty('CARDS', JSON.stringify(cards));
  // Los depósitos a plazo se leen como máximo una vez cada 12 horas, para no gastar el límite diario de Gmail.
  var daps = null, cached = props.getProperty('DAPS'), at = Number(props.getProperty('DAPS_AT') || 0);
  if (since && cached && Date.now() - at < 12 * 3600000) { try { daps = JSON.parse(cached); } catch (e) {} }
  if (!daps) {
    daps = [];
    GmailApp.search(BUSQUEDA_DAP, 0, 50).forEach(function (t) {
      t.getMessages().forEach(function (m) {
        var it = dap_(m);
        if (it) daps.push(it);
      });
    });
    try { props.setProperty('DAPS', JSON.stringify(daps)); props.setProperty('DAPS_AT', String(Date.now())); } catch (e) {}
  }
  daps.forEach(function (it) { if (!ids[it.id]) out.push(it); });
  return out;
}

function parsear_(m) {
  var subj = m.getSubject() || '';
  var body = (m.getPlainBody() || '').replace(/\s+/g, ' ').trim();
  var txt = subj + ' | ' + body;
  if (/dep[oó]sito a plazo/i.test(txt)) return dap_(m);
  var kind = 'gasto';
  var dest = (body.match(/Destino\s*:?\s*Producto\s*:?\s*([A-Za-zÁÉÍÓÚáéíóúñÑ ]{3,40}?)\s*(?:N[°º]|Nro|Numero|Número|Comentario|$)/i) || [])[1] || '';
  if (/rechazad|no (?:se )?pudo (?:ser )?realizar|anulad|revers/i.test(subj + ' ' + body.slice(0, 400))) kind = 'rechazo';
  else if (/entre mis cuentas|traspaso/i.test(subj + ' ' + body.slice(0, 300))) kind = 'traspaso';
  else if (/tarjeta|cr[eé]dito/i.test(dest) || /pago (?:de )?(?:tu |su )?tarjeta/i.test(txt)) kind = 'pagotc';
  else if (/cuenta ?rut|cuenta ?pro|cuenta vista|cuenta corriente|ahorro|chequera/i.test(dest) && !/destinatario|nombre\s*:/i.test(body)) kind = 'traspaso';
  if (kind === 'gasto' && /abono|dep[oó]sito|transferencia recibida|te transfiri|recibiste/i.test(txt) && !/compra|cargo|pago/i.test(txt)) return null;
  var NUM = '(\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:,\\d{1,2})?)';
  var mm = txt.match(new RegExp('(?:por|monto(?: total)?:?)\\s*(USD|US\\$|U\\$S|\\$|CLP)?\\s?' + NUM, 'i')) ||
           txt.match(new RegExp('(USD|US\\$|U\\$S|\\$)\\s?' + NUM, 'i'));
  if (!mm) return null;
  var value = parseFloat(mm[2].replace(/\./g, '').replace(',', '.'));
  if (!value) return null;
  var currency = /U/i.test(mm[1] || '') ? 'USD' : 'CLP';
  var amount = currency === 'USD' ? Math.round(value * dolar_()) : Math.round(value);
  var merchant = '';
  var holder = ((body.match(/Estimado\(?a?\)?\s*:?\s*([A-ZÁÉÍÓÚÑ ]{5,60}?)(?=\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]|\s*[,:]|$)/) || body.match(/^\s*(?:Hola\s+)?([A-ZÁÉÍÓÚÑ]{2,}(?: [A-ZÁÉÍÓÚÑ]{2,}){1,5})\b/) || [])[1] || '').trim();
  var hacia = body.match(/Hacia\s*:?\s*Nombre\s*:?\s*(.+?)\s+RUT\b/i);
  if (hacia) {
    var to = hacia[1].trim();
    var hw = holder.toUpperCase().split(/\s+/).filter(function (w) { return w.length > 2; });
    var tw = to.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (hw.length >= 2 && hw.slice(0, 2).every(function (w) { return tw.indexOf(w.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) >= 0; })) kind = 'traspaso';
    merchant = 'Transferencia a ' + to.toLowerCase().replace(/(^|\s)\S/g, function (c) { return c.toUpperCase(); });
    // Plata que mandas a tu cuenta Copec Pay es para bencina: se cuenta como gasto de transporte, no como traspaso.
    var banco = (body.match(/Hacia\s*:?.*?Banco\s*:?\s*([A-Za-zÁÉÍÓÚáéíóúñÑ ]{3,30}?)\s+(?:N[°º]|Producto|E-?mail|Comentario|$)/i) || [])[1] || '';
    var coment = (body.match(/Comentario\s*:?\s*([^|]{1,40}?)(?:\s{2,}|$|\s+(?:Operaci|600 ?200|bancoestado))/i) || [])[1] || '';
    if (/copec/i.test(banco)) { kind = 'gasto'; merchant = 'Copec Pay' + (coment ? ' (' + coment.trim() + ')' : ' (bencina)'); }
  }
  var me = !merchant && txt.match(/\ben\s+(.{3,80}?)\s+asociad[oa]/i);
  if (me) merchant = me[1].replace(/\s+\S*\.(?:com|co|cl|net|io)\S*/ig, '').replace(/\s+(?:CL|CHL|US|USA)$/i, '').trim().slice(0, 40);
  var mc = !merchant && txt.match(/(?:comercio|establecimiento)\s*:?\s*([^.,;|]{3,40})/i);
  if (mc) merchant = mc[1].replace(/\s+(?:el|con|por|fecha|monto|a las|hora|asociad\w*)\b.*$/i, '').trim();
  if (!merchant) {
    var re = /\ben\s+([A-ZÁÉÍÓÚÑ0-9][A-ZÁÉÍÓÚÑ0-9*&'.\- ]{2,39})(?=\s+(?:el|con|por|a las|hora|asociad\w*)\b|[.,;|]|$)/g, r;
    while ((r = re.exec(txt))) { if (/[A-ZÁÉÍÓÚÑ]{2}/.test(r[1])) { merchant = r[1].trim(); break; } }
  }
  var tj = txt.match(/tarjeta de (cr[eé]dito|d[eé]bito)/i);
  var card = (txt.match(/terminada en\s*\**\s*(\d{4})/i) || [])[1] || '';
  var pay = tj ? (/cr/i.test(tj[1]) ? 'credito' : 'debito') : hacia || /Desde\s*:?\s*Producto|con cargo a (?:su |tu )?cuenta|cuenta corriente/i.test(body) ? 'debito' : /cr[eé]dito/i.test(txt) ? 'credito' : (/d[eé]bito|cuentarut|cuenta rut|redcompra|vista|chequera/i.test(txt) ? 'debito' : '');
  var d = m.getDate();
  var dm = body.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  if (dm) {
    var y = Number(dm[3]); if (y < 100) y += 2000;
    var cand = new Date(y, Number(dm[2]) - 1, Number(dm[1]), 12);
    if (!isNaN(cand) && Math.abs(cand - d) < 10 * 86400000) d = cand;
  }
  return {
    kind: kind,
    dest: dest.trim(),
    id: m.getId(),
    date: Utilities.formatDate(d, 'America/Santiago', 'yyyy-MM-dd'),
    amount: amount,
    currency: currency,
    original: value,
    merchant: merchant,
    pay: pay,
    card: card,
    subject: subj.slice(0, 120)
  };
}

function dap_(m) {
  var body = (m.getSubject() || '') + ' | ' + (m.getPlainBody() || '').replace(/\s+/g, ' ');
  if (!/realizaste|contrataci|renova|renov[oó]|exitosamente/i.test(body)) return null;
  var num = function (re) { var r = body.match(re); return r ? Number(r[1].replace(/\./g, '').replace(',', '.')) : 0; };
  var fecha = function (re) { var r = body.match(re); return r ? r[3] + '-' + ('0' + r[2]).slice(-2) + '-' + ('0' + r[1]).slice(-2) : ''; };
  var amount = num(/Plazo por \$\s?([\d.]+)/i) || num(/monto (?:inicial|invertido|depositado)\s*:?\s*\$\s?([\d.]+)/i);
  var start = fecha(/Fecha de dep[oó]sito\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i) || fecha(/con fecha (\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  var end = fecha(/vencimiento\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  if (!amount || !start || !end) return null;
  return {
    kind: 'dap',
    id: m.getId(),
    date: start,
    start: start,
    end: end,
    amount: amount,
    final: num(/Monto final\s*:?\s*\$\s?([\d.]+)/i),
    rate: num(/Tasa de inter[eé]s del per[ií]odo\s*:?\s*([\d.,]+)\s*%/i) || num(/Tasa[^:]{0,30}:\s*([\d,]+)\s*%/i),
    days: num(/Plazo\s*:\s*(\d+)\s*d[ií]as/i),
    renovable: /renovable/i.test(body),
    account: ((body.match(/Cuenta de cargo\s*:?\s*([^.|]{3,40})/i) || [])[1] || '').trim()
  };
}

function dolar_() {
  var c = CacheService.getScriptCache(), v = c.get('USD');
  if (v) return Number(v);
  try {
    var d = JSON.parse(UrlFetchApp.fetch('https://mindicador.cl/api/dolar', { muteHttpExceptions: true }).getContentText());
    var val = d && d.serie && d.serie[0] && d.serie[0].valor;
    if (val) { c.put('USD', String(val), 21600); return val; }
  } catch (e) {}
  return 950;
}
