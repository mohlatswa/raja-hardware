/* ===================== setup ===================== */
var db = supabase.createClient(window.RH_CONFIG.SUPABASE_URL, window.RH_CONFIG.SUPABASE_ANON_KEY);
var PAGE_SIZE = 50;
var S = { role: null, customer: null, admin: null };

var ERR_MSG = {
  insufficient_balance: 'Insufficient balance.',
  insufficient_stock: 'Not enough stock on hand.',
  invalid_amount: 'Enter a valid amount.',
  invalid_quantity: 'Enter a valid quantity.',
  forbidden: 'You do not have permission to do that.',
  unauthorized: 'Your session expired — please log in again.',
  not_found: 'Not found.',
  already_reviewed: 'This request was already reviewed.',
  order_not_open: 'This order is no longer open.',
  order_not_found: 'Order not found.',
  material_not_found_for_branch: 'That material is not stocked at this branch.',
  customer_not_found: 'Customer not found.'
};

function esc(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fmtR(n) {
  n = Number(n || 0);
  return 'R ' + n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtDate(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  return d.toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
}
function toast(msg, kind) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (kind ? ' ' + kind : '');
  clearTimeout(toast._h);
  toast._h = setTimeout(function () { t.className = ''; }, 3200);
}
function friendlyErr(e) {
  var msg = (e && e.message) || '';
  for (var k in ERR_MSG) if (msg.indexOf(k) !== -1) return ERR_MSG[k];
  return msg || 'Something went wrong.';
}
async function call(fn, args) {
  var res = await db.rpc(fn, args);
  if (res.error) throw res.error;
  return res.data;
}

function openModal(html) {
  document.getElementById('modal-body').innerHTML = html;
  document.getElementById('modal-overlay').classList.add('show');
}
function closeModal() {
  document.getElementById('modal-overlay').classList.remove('show');
  document.getElementById('modal-body').innerHTML = '';
}
document.getElementById('modal-overlay').addEventListener('click', function (e) {
  if (e.target.id === 'modal-overlay') closeModal();
});

/* ===================== boot / session ===================== */
window.addEventListener('DOMContentLoaded', boot);

async function boot() {
  wireLogin();
  wireCustomerPortal();
  wireAdminPortal();

  var role = localStorage.getItem('rh_role');
  try {
    if (role === 'customer') {
      var cId = localStorage.getItem('rh_cust_id'), cTok = localStorage.getItem('rh_cust_token');
      var prof = cId && cTok ? await call('restore_customer_session', { p_customer_id: cId, p_token: cTok }) : null;
      if (prof) return enterCustomer(prof);
    } else if (role === 'admin') {
      var aId = localStorage.getItem('rh_admin_id'), aTok = localStorage.getItem('rh_admin_token');
      var adm = aId && aTok ? await call('restore_admin_session', { p_actor_id: aId, p_token: aTok }) : null;
      if (adm) return enterAdmin(adm);
    }
  } catch (e) { /* fall through to login */ }
  clearSession();
}

function clearSession() {
  localStorage.removeItem('rh_role');
  localStorage.removeItem('rh_cust_id'); localStorage.removeItem('rh_cust_token');
  localStorage.removeItem('rh_admin_id'); localStorage.removeItem('rh_admin_token');
  document.getElementById('app-customer').classList.add('hidden');
  document.getElementById('app-admin').classList.add('hidden');
  document.getElementById('screen-login').classList.remove('hidden');
}

/* ===================== login screen ===================== */
function wireLogin() {
  var tabCust = document.getElementById('tab-role-customer'), tabStaff = document.getElementById('tab-role-staff');
  var formCust = document.getElementById('form-customer-login'), formStaff = document.getElementById('form-staff-login');
  tabCust.onclick = function () {
    tabCust.classList.add('active'); tabStaff.classList.remove('active');
    formCust.classList.remove('hidden'); formStaff.classList.add('hidden');
  };
  tabStaff.onclick = function () {
    tabStaff.classList.add('active'); tabCust.classList.remove('active');
    formStaff.classList.remove('hidden'); formCust.classList.add('hidden');
  };

  formCust.addEventListener('submit', async function (e) {
    e.preventDefault();
    var errEl = document.getElementById('cust-login-err'); errEl.classList.remove('show');
    var id = document.getElementById('cust-login-id').value.trim();
    var pin = document.getElementById('cust-login-pin').value.trim();
    try {
      var res = await call('customer_login', { p_identifier: id, p_pin: pin });
      if (!res) { errEl.textContent = 'Incorrect account/phone or PIN.'; errEl.classList.add('show'); return; }
      localStorage.setItem('rh_role', 'customer');
      localStorage.setItem('rh_cust_id', res.id);
      localStorage.setItem('rh_cust_token', res.session_token);
      enterCustomer(res);
    } catch (err) { errEl.textContent = friendlyErr(err); errEl.classList.add('show'); }
  });

  formStaff.addEventListener('submit', async function (e) {
    e.preventDefault();
    var errEl = document.getElementById('staff-login-err'); errEl.classList.remove('show');
    var user = document.getElementById('staff-login-user').value.trim();
    var pass = document.getElementById('staff-login-pass').value;
    try {
      var res = await call('admin_login', { p_username: user, p_password: pass });
      if (!res) { errEl.textContent = 'Incorrect username or password.'; errEl.classList.add('show'); return; }
      localStorage.setItem('rh_role', 'admin');
      localStorage.setItem('rh_admin_id', res.id);
      localStorage.setItem('rh_admin_token', res.session_token);
      enterAdmin(res);
    } catch (err) { errEl.textContent = friendlyErr(err); errEl.classList.add('show'); }
  });
}

/* ===================== tab switching helper ===================== */
function wireTabs(tabsSelector, loaders) {
  document.querySelectorAll(tabsSelector + ' .tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll(tabsSelector + ' .tab-btn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      var name = btn.getAttribute('data-tab');
      document.querySelectorAll('.tabpane').forEach(function (p) { p.classList.remove('show'); });
      var pane = document.getElementById('pane-' + name);
      if (pane) pane.classList.add('show');
      if (loaders[name]) loaders[name]();
    });
  });
}

/* ===================== CUSTOMER PORTAL ===================== */
function C(extra) {
  var base = { p_customer_id: S.customer.id, p_token: S.customer.session_token };
  return Object.assign(base, extra || {});
}

function enterCustomer(profile) {
  S.role = 'customer'; S.customer = profile;
  document.getElementById('screen-login').classList.add('hidden');
  document.getElementById('app-admin').classList.add('hidden');
  document.getElementById('app-customer').classList.remove('hidden');
  document.getElementById('cust-who-name').textContent = profile.full_name;
  document.getElementById('cust-who-acct').textContent = profile.account_number;
  refreshCustBalance();
  loadCustStatement(true);
  loadCustNotifBadge();
}

async function refreshCustBalance() {
  try {
    var p = await call('customer_my_profile', C());
    S.customer.balance = p.balance;
    document.getElementById('cust-balance-amt').textContent = fmtR(p.balance);
    document.getElementById('cust-balance-acct').textContent = p.account_number + ' · ' + p.phone;
  } catch (e) { handleAuthErr(e); }
}

function handleAuthErr(e) {
  if ((e && e.message || '').indexOf('unauthorized') !== -1) {
    toast('Session expired — please log in again.', 'err');
    clearSession();
  } else {
    toast(friendlyErr(e), 'err');
  }
}

function wireCustomerPortal() {
  document.getElementById('btn-cust-logout').onclick = async function () {
    try { await call('customer_logout', C()); } catch (e) {}
    clearSession();
  };
  document.getElementById('btn-open-deposit-request').onclick = openDepositRequestModal;

  wireTabs('#app-customer .tabs', {
    'cust-statement': function () { loadCustStatement(true); },
    'cust-deposits': loadCustDeposits,
    'cust-orders': loadCustOrders,
    'cust-notifications': loadCustNotifications
  });

  document.getElementById('btn-cust-stmt-filter').onclick = function () { loadCustStatement(true); };
  document.getElementById('btn-cust-stmt-more').onclick = function () { loadCustStatement(false); };
}

var custStmtOffset = 0;
async function loadCustStatement(reset) {
  if (reset) { custStmtOffset = 0; document.querySelector('#cust-stmt-table tbody').innerHTML = ''; }
  var type = document.getElementById('cust-stmt-type').value || null;
  var from = document.getElementById('cust-stmt-from').value;
  var to = document.getElementById('cust-stmt-to').value;
  try {
    var rows = await call('customer_my_transactions', C({
      p_type: type, p_from: from ? from + 'T00:00:00' : null, p_to: to ? to + 'T23:59:59' : null,
      p_limit: PAGE_SIZE, p_offset: custStmtOffset
    }));
    var tbody = document.querySelector('#cust-stmt-table tbody');
    if (reset && (!rows || !rows.length)) tbody.innerHTML = '<tr><td colspan="6" class="empty">No transactions yet.</td></tr>';
    (rows || []).forEach(function (t) {
      tbody.insertAdjacentHTML('beforeend', '<tr><td>' + fmtDate(t.created_at) + '</td>' +
        '<td><span class="badge b-' + t.type + '">' + esc(t.type.replace('_', ' ')) + '</span></td>' +
        '<td>' + esc(t.description || '') + '</td><td>' + esc(t.branch_name || '') + '</td>' +
        '<td class="num ' + (t.amount >= 0 ? 'amt-pos' : 'amt-neg') + '">' + (t.amount >= 0 ? '+' : '') + fmtR(t.amount) + '</td>' +
        '<td class="num">' + fmtR(t.balance_after) + '</td></tr>');
    });
    custStmtOffset += (rows || []).length;
    document.getElementById('btn-cust-stmt-more').style.display = (rows && rows.length === PAGE_SIZE) ? '' : 'none';
  } catch (e) { handleAuthErr(e); }
}

async function loadCustDeposits() {
  var list = document.getElementById('cust-deposits-list');
  try {
    var rows = await call('customer_my_deposit_requests', C());
    list.innerHTML = (rows && rows.length) ? rows.map(function (r) {
      return '<div class="list-row"><div class="body"><b>' + fmtR(r.amount) + '</b> <span class="badge b-' + r.status + '">' + esc(r.status) + '</span>' +
        '<div class="meta">' + fmtDate(r.requested_at) + (r.note ? ' — ' + esc(r.note) : '') + '</div></div></div>';
    }).join('') : '<div class="empty">No deposit requests yet.</div>';
  } catch (e) { handleAuthErr(e); }
}

async function loadCustOrders() {
  var list = document.getElementById('cust-orders-list');
  try {
    var rows = await call('customer_my_orders', C());
    list.innerHTML = (rows && rows.length) ? rows.map(function (o) {
      var mats = (o.materials || []).map(function (m) {
        return '<div class="meta">' + m.quantity + ' x ' + esc(m.material_name) + ' — ' + fmtR(m.unit_cost * m.quantity) + '</div>';
      }).join('');
      return '<div class="list-row"><div class="body"><b>Order #' + o.id + '</b> <span class="badge b-' + o.status + '">' + esc(o.status) + '</span>' +
        ' <span class="muted">' + esc(o.branch_name) + '</span>' +
        '<div class="meta">' + esc(o.description || '') + ' — total ' + fmtR(o.total_cost) + ' — ' + fmtDate(o.created_at) + '</div>' +
        mats + '</div></div>';
    }).join('') : '<div class="empty">No orders yet.</div>';
  } catch (e) { handleAuthErr(e); }
}

async function loadCustNotifBadge() {
  try {
    var rows = await call('customer_my_notifications', C({ p_unread_only: true }));
    var badge = document.getElementById('cust-unread-badge');
    badge.textContent = (rows && rows.length) ? '(' + rows.length + ')' : '';
  } catch (e) {}
}

async function loadCustNotifications() {
  var list = document.getElementById('cust-notifications-list');
  try {
    var rows = await call('customer_my_notifications', C({ p_unread_only: false }));
    list.innerHTML = (rows && rows.length) ? rows.map(function (n) {
      return '<div class="list-row ' + (n.read_at ? '' : 'unread') + '" data-id="' + n.id + '">' +
        (n.read_at ? '' : '<span class="dot"></span>') +
        '<div class="body">' + esc(n.message) + '<div class="meta">' + fmtDate(n.created_at) + '</div></div></div>';
    }).join('') : '<div class="empty">No notifications yet.</div>';
    list.querySelectorAll('.list-row.unread').forEach(function (row) {
      row.style.cursor = 'pointer';
      row.addEventListener('click', async function () {
        try {
          await call('customer_mark_notification_read', C({ p_notification_id: Number(row.getAttribute('data-id')) }));
          loadCustNotifications(); loadCustNotifBadge();
        } catch (e) { handleAuthErr(e); }
      });
    });
  } catch (e) { handleAuthErr(e); }
}

function openDepositRequestModal() {
  openModal(
    '<h3>Request Top-Up</h3>' +
    '<form id="f-deposit-req">' +
    '<div class="field"><label>Amount (R)</label><input type="number" step="0.01" min="0.01" id="dr-amount" required /></div>' +
    '<div class="field"><label>Note (optional)</label><textarea id="dr-note" placeholder="e.g. EFT reference, cash handed to branch..."></textarea></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="dr-cancel">Cancel</button><button type="submit" class="btn">Submit Request</button></div>' +
    '</form>'
  );
  document.getElementById('dr-cancel').onclick = closeModal;
  document.getElementById('f-deposit-req').addEventListener('submit', async function (e) {
    e.preventDefault();
    var amount = parseFloat(document.getElementById('dr-amount').value);
    var note = document.getElementById('dr-note').value.trim();
    try {
      await call('customer_request_deposit', C({ p_amount: amount, p_note: note || null }));
      toast('Top-up request submitted.', 'ok');
      closeModal();
      loadCustDeposits();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

/* ===================== ADMIN PORTAL ===================== */
function A(extra) {
  var base = { p_actor_id: S.admin.id, p_token: S.admin.session_token };
  return Object.assign(base, extra || {});
}

async function enterAdmin(profile) {
  S.role = 'admin'; S.admin = profile;
  document.getElementById('screen-login').classList.add('hidden');
  document.getElementById('app-customer').classList.add('hidden');
  document.getElementById('app-admin').classList.remove('hidden');
  document.getElementById('admin-who-name').textContent = profile.full_name;
  document.getElementById('admin-who-role').textContent = profile.role === 'owner' ? 'Owner' : 'Staff';

  if (profile.role === 'owner') {
    document.querySelectorAll('.owner-only').forEach(function (el) { el.classList.remove('hidden'); });
    document.getElementById('admin-branch-switch').classList.remove('hidden');
  }

  var branches = await call('admin_list_branches', A());
  S.admin.branches = branches || [];
  if (profile.role === 'owner') {
    var sel = document.getElementById('admin-branch-switch');
    sel.innerHTML = S.admin.branches.map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + '</option>'; }).join('');
    sel.onchange = function () { S.admin.currentBranchId = sel.value; refreshAdminActiveTab(); };
    S.admin.currentBranchId = S.admin.branches[0] && S.admin.branches[0].id;
  } else {
    S.admin.currentBranchId = profile.branch_id;
  }

  loadAdminDashboard();
}

function refreshAdminActiveTab() {
  var active = document.querySelector('#admin-tabs .tab-btn.active');
  if (!active) return;
  var name = active.getAttribute('data-tab');
  var loaders = { 'admin-dashboard': loadAdminDashboard, 'admin-customers': loadAdminCustomers,
    'admin-materials': loadAdminMaterials, 'admin-deposits': loadAdminDeposits,
    'admin-orders': loadAdminOrders, 'admin-transactions': function () { loadAdminTransactions(true); },
    'admin-branches': loadAdminBranchesTable, 'admin-staff': function () {} };
  if (loaders[name]) loaders[name]();
}

function wireAdminPortal() {
  document.getElementById('btn-admin-logout').onclick = async function () {
    try { await call('admin_logout', A()); } catch (e) {}
    clearSession();
  };

  wireTabs('#admin-tabs', {
    'admin-dashboard': loadAdminDashboard,
    'admin-customers': loadAdminCustomers,
    'admin-materials': loadAdminMaterials,
    'admin-deposits': loadAdminDeposits,
    'admin-orders': loadAdminOrders,
    'admin-transactions': function () { loadAdminTransactions(true); },
    'admin-branches': loadAdminBranchesTable,
    'admin-staff': function () {}
  });

  document.getElementById('btn-open-new-customer').onclick = openNewCustomerModal;
  document.getElementById('btn-admin-cust-search').onclick = loadAdminCustomers;
  document.getElementById('admin-cust-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadAdminCustomers(); });

  document.getElementById('btn-open-new-material').onclick = openNewMaterialModal;
  document.getElementById('admin-mat-search').addEventListener('input', debounce(loadAdminMaterials, 300));
  document.getElementById('admin-mat-lowonly').addEventListener('change', loadAdminMaterials);

  document.getElementById('btn-open-new-order').onclick = openNewOrderModal;
  document.getElementById('btn-admin-orders-filter').onclick = loadAdminOrders;

  document.getElementById('btn-admin-txn-filter').onclick = function () { loadAdminTransactions(true); };
  document.getElementById('btn-admin-txn-more').onclick = function () { loadAdminTransactions(false); };

  document.getElementById('btn-open-new-branch').onclick = openNewBranchModal;
  document.getElementById('btn-open-new-staff').onclick = openNewStaffModal;
}

function debounce(fn, ms) {
  var h; return function () { clearTimeout(h); var args = arguments; h = setTimeout(function () { fn.apply(null, args); }, ms); };
}

/* ---- dashboard ---- */
async function loadAdminDashboard() {
  try {
    var s = await call('admin_dashboard_summary', A({ p_branch_id: S.admin.currentBranchId }));
    document.getElementById('admin-kpis').innerHTML =
      kpi(fmtR(s.total_customer_balance), 'Total Customer Balances') +
      kpi(fmtR(s.today_deposits), "Today's Deposits") +
      kpi(s.pending_deposit_requests, 'Pending Deposit Requests') +
      kpi(s.open_orders, 'Open Orders') +
      kpi(s.low_stock_count, 'Low Stock Items', s.low_stock_count > 0);
    var mats = await call('admin_list_materials', A({ p_branch_id: S.admin.currentBranchId, p_search: null, p_low_stock_only: true }));
    var box = document.getElementById('admin-low-stock-list');
    box.innerHTML = (mats && mats.length) ? '<div class="list">' + mats.map(function (m) {
      return '<div class="list-row"><div class="body"><b>' + esc(m.name) + '</b> <span class="muted">' + esc(m.sku) + '</span>' +
        '<div class="meta">' + m.quantity_on_hand + ' ' + esc(m.unit) + ' on hand (threshold ' + m.low_stock_threshold + ')</div></div>' +
        '<span class="badge b-low">Low</span></div>';
    }).join('') + '</div>' : '<div class="empty">Nothing low on stock.</div>';
  } catch (e) { handleAuthErr(e); }
}
function kpi(value, label, alert) {
  return '<div class="kpi' + (alert ? ' alert' : '') + '"><b>' + value + '</b><span>' + esc(label) + '</span></div>';
}

/* ---- customers ---- */
async function loadAdminCustomers() {
  var tbody = document.querySelector('#admin-customers-table tbody');
  try {
    var search = document.getElementById('admin-cust-search').value.trim() || null;
    var rows = await call('admin_list_customers', A({ p_search: search, p_limit: 100, p_offset: 0 }));
    tbody.innerHTML = (rows && rows.length) ? rows.map(function (c) {
      return '<tr><td>' + esc(c.account_number) + '</td><td>' + esc(c.full_name) + '</td><td>' + esc(c.phone) + '</td>' +
        '<td class="num">' + fmtR(c.balance) + '</td><td>' + (c.is_active ? '<span class="badge b-approved">Active</span>' : '<span class="badge b-rejected">Inactive</span>') + '</td>' +
        '<td><button class="btn ghost sm" data-id="' + c.id + '">View</button></td></tr>';
    }).join('') : '<tr><td colspan="6" class="empty">No customers found.</td></tr>';
    tbody.querySelectorAll('button[data-id]').forEach(function (btn) {
      btn.onclick = function () { openCustomerDetailModal(btn.getAttribute('data-id')); };
    });
  } catch (e) { handleAuthErr(e); }
}

function openNewCustomerModal() {
  openModal(
    '<h3>New Customer</h3>' +
    '<form id="f-new-cust">' +
    '<div class="grid2"><div class="field"><label>Name</label><input type="text" id="nc-fname" required /></div>' +
    '<div class="field"><label>Surname</label><input type="text" id="nc-lname" required /></div></div>' +
    '<div class="grid2"><div class="field"><label>Cellphone Number</label><input type="text" id="nc-phone" required /></div>' +
    '<div class="field"><label>ID Number</label><input type="text" id="nc-idnum" /></div></div>' +
    '<div class="field"><label>Address</label><textarea id="nc-address"></textarea></div>' +
    '<div class="field"><label>Initial PIN (4-6 digits)</label><input type="text" id="nc-pin" inputmode="numeric" minlength="4" maxlength="6" required /></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="nc-cancel">Cancel</button><button type="submit" class="btn">Create</button></div>' +
    '</form>'
  );
  document.getElementById('nc-cancel').onclick = closeModal;
  document.getElementById('f-new-cust').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      var res = await call('admin_create_customer', A({
        p_first_name: document.getElementById('nc-fname').value.trim(),
        p_last_name: document.getElementById('nc-lname').value.trim(),
        p_phone: document.getElementById('nc-phone').value.trim(),
        p_initial_pin: document.getElementById('nc-pin').value.trim(),
        p_id_number: document.getElementById('nc-idnum').value.trim() || null,
        p_address: document.getElementById('nc-address').value.trim() || null
      }));
      toast('Customer created: ' + res.account_number, 'ok');
      closeModal(); loadAdminCustomers();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

async function openCustomerDetailModal(customerId) {
  var c;
  try { c = await call('admin_customer_detail', A({ p_customer_id: customerId })); }
  catch (e) { return handleAuthErr(e); }
  var isOwner = S.admin.role === 'owner';
  openModal(
    '<h3>' + esc(c.full_name) + '</h3>' +
    '<p class="muted">' + esc(c.account_number) + ' · ' + esc(c.phone) + '</p>' +
    (c.id_number || c.address ? '<p class="muted">' + (c.id_number ? 'ID: ' + esc(c.id_number) : '') +
      (c.id_number && c.address ? ' · ' : '') + (c.address ? esc(c.address) : '') + '</p>' : '') +
    '<p style="font-size:26px;font-weight:800">' + fmtR(c.balance) + '</p>' +
    '<form id="f-cd-edit" style="margin-bottom:16px">' +
    '<div class="grid2"><div class="field"><label>Name</label><input type="text" id="cd-fname" value="' + esc(c.first_name) + '" required /></div>' +
    '<div class="field"><label>Surname</label><input type="text" id="cd-lname" value="' + esc(c.last_name) + '" required /></div></div>' +
    '<div class="grid2"><div class="field"><label>Cellphone Number</label><input type="text" id="cd-phone" value="' + esc(c.phone) + '" required /></div>' +
    '<div class="field"><label>ID Number</label><input type="text" id="cd-idnum" value="' + esc(c.id_number || '') + '" /></div></div>' +
    '<div class="field"><label>Address</label><textarea id="cd-address">' + esc(c.address || '') + '</textarea></div>' +
    '<button class="btn sm ghost block" type="submit">Save Details</button></form>' +
    '<div class="grid2">' +
    '<form id="f-cd-deposit"><label>Record Deposit</label><input type="number" step="0.01" min="0.01" id="cd-dep-amt" placeholder="Amount" required />' +
    '<input type="text" id="cd-dep-note" placeholder="Note (optional)" style="margin-top:8px" /><button class="btn sm block" style="margin-top:8px" type="submit">Deposit</button></form>' +
    '<form id="f-cd-withdraw"><label>Record Withdrawal</label><input type="number" step="0.01" min="0.01" id="cd-wd-amt" placeholder="Amount" required />' +
    '<input type="text" id="cd-wd-note" placeholder="Note (optional)" style="margin-top:8px" /><button class="btn sm dark block" style="margin-top:8px" type="submit">Withdraw</button></form>' +
    '</div>' +
    (isOwner ?
      '<form id="f-cd-adjust" style="margin-top:14px"><label>Adjust Balance (owner) — use negative for a decrease</label>' +
      '<input type="number" step="0.01" id="cd-adj-amt" placeholder="Amount (+/-)" required />' +
      '<input type="text" id="cd-adj-note" placeholder="Reason" required style="margin-top:8px" />' +
      '<button class="btn sm ghost block" style="margin-top:8px" type="submit">Apply Adjustment</button></form>' : '') +
    '<div class="row-between" style="margin-top:16px">' +
    '<button class="btn ghost sm" id="cd-reset-pin">Reset PIN</button>' +
    '<button class="btn ' + (c.is_active ? 'danger' : '') + ' sm" id="cd-toggle-active">' + (c.is_active ? 'Deactivate' : 'Activate') + '</button>' +
    '</div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="cd-close">Close</button></div>'
  );
  document.getElementById('cd-close').onclick = closeModal;

  document.getElementById('f-cd-edit').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_update_customer', A({
        p_customer_id: c.id, p_first_name: document.getElementById('cd-fname').value.trim(),
        p_last_name: document.getElementById('cd-lname').value.trim(), p_phone: document.getElementById('cd-phone').value.trim(),
        p_id_number: document.getElementById('cd-idnum').value.trim() || null, p_address: document.getElementById('cd-address').value.trim() || null
      }));
      toast('Details saved.', 'ok'); closeModal(); loadAdminCustomers();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
  document.getElementById('f-cd-deposit').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_record_deposit', A({ p_customer_id: c.id, p_branch_id: S.admin.currentBranchId,
        p_amount: parseFloat(document.getElementById('cd-dep-amt').value), p_note: document.getElementById('cd-dep-note').value.trim() || null }));
      toast('Deposit recorded.', 'ok'); closeModal(); loadAdminCustomers(); loadAdminDashboard();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
  document.getElementById('f-cd-withdraw').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_record_withdrawal', A({ p_customer_id: c.id, p_branch_id: S.admin.currentBranchId,
        p_amount: parseFloat(document.getElementById('cd-wd-amt').value), p_note: document.getElementById('cd-wd-note').value.trim() || null }));
      toast('Withdrawal recorded.', 'ok'); closeModal(); loadAdminCustomers(); loadAdminDashboard();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
  var adjForm = document.getElementById('f-cd-adjust');
  if (adjForm) adjForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_adjust_balance', A({ p_customer_id: c.id, p_branch_id: S.admin.currentBranchId,
        p_amount: parseFloat(document.getElementById('cd-adj-amt').value), p_note: document.getElementById('cd-adj-note').value.trim() }));
      toast('Adjustment applied.', 'ok'); closeModal(); loadAdminCustomers(); loadAdminDashboard();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
  document.getElementById('cd-reset-pin').onclick = async function () {
    var pin = prompt('New PIN (4-6 digits):'); if (!pin) return;
    try { await call('admin_reset_customer_pin', A({ p_customer_id: c.id, p_new_pin: pin.trim() })); toast('PIN reset.', 'ok'); }
    catch (e2) { toast(friendlyErr(e2), 'err'); }
  };
  document.getElementById('cd-toggle-active').onclick = async function () {
    try {
      await call('admin_set_customer_active', A({ p_customer_id: c.id, p_is_active: !c.is_active }));
      toast('Updated.', 'ok'); closeModal(); loadAdminCustomers();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  };
}

/* ---- materials ---- */
async function loadAdminMaterials() {
  var tbody = document.querySelector('#admin-materials-table tbody');
  try {
    var search = document.getElementById('admin-mat-search').value.trim() || null;
    var lowOnly = document.getElementById('admin-mat-lowonly').checked;
    var rows = await call('admin_list_materials', A({ p_branch_id: S.admin.currentBranchId, p_search: search, p_low_stock_only: lowOnly }));
    tbody.innerHTML = (rows && rows.length) ? rows.map(function (m) {
      var low = m.quantity_on_hand <= m.low_stock_threshold;
      return '<tr><td>' + esc(m.sku) + '</td><td>' + esc(m.name) + (low ? ' <span class="badge b-low">Low</span>' : '') + '</td>' +
        '<td>' + esc(m.unit) + '</td><td class="num">' + m.quantity_on_hand + '</td><td class="num">' + fmtR(m.unit_cost) + '</td>' +
        '<td><button class="btn ghost sm" data-id="' + m.id + '">Manage</button></td></tr>';
    }).join('') : '<tr><td colspan="6" class="empty">No materials found.</td></tr>';
    tbody.querySelectorAll('button[data-id]').forEach(function (btn) {
      var m = rows.find(function (r) { return r.id === btn.getAttribute('data-id'); });
      btn.onclick = function () { openManageMaterialModal(m); };
    });
  } catch (e) { handleAuthErr(e); }
}

function openNewMaterialModal() {
  openModal(
    '<h3>New Material</h3>' +
    '<form id="f-new-mat">' +
    '<div class="grid2"><div class="field"><label>SKU</label><input type="text" id="nm-sku" required /></div>' +
    '<div class="field"><label>Name</label><input type="text" id="nm-name" required /></div></div>' +
    '<div class="grid2"><div class="field"><label>Unit</label><input type="text" id="nm-unit" value="each" required /></div>' +
    '<div class="field"><label>Category</label><input type="text" id="nm-cat" /></div></div>' +
    '<div class="grid2"><div class="field"><label>Unit Cost (R)</label><input type="number" step="0.01" min="0" id="nm-cost" required /></div>' +
    '<div class="field"><label>Low Stock Threshold</label><input type="number" step="0.01" min="0" id="nm-low" value="0" required /></div></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="nm-cancel">Cancel</button><button type="submit" class="btn">Create</button></div>' +
    '</form>'
  );
  document.getElementById('nm-cancel').onclick = closeModal;
  document.getElementById('f-new-mat').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_create_material', A({
        p_branch_id: S.admin.currentBranchId, p_sku: document.getElementById('nm-sku').value.trim(),
        p_name: document.getElementById('nm-name').value.trim(), p_unit: document.getElementById('nm-unit').value.trim(),
        p_unit_cost: parseFloat(document.getElementById('nm-cost').value), p_low_stock_threshold: parseFloat(document.getElementById('nm-low').value),
        p_category: document.getElementById('nm-cat').value.trim() || null
      }));
      toast('Material created.', 'ok'); closeModal(); loadAdminMaterials();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

function openManageMaterialModal(m) {
  openModal(
    '<h3>' + esc(m.name) + '</h3><p class="muted">' + esc(m.sku) + ' · ' + m.quantity_on_hand + ' ' + esc(m.unit) + ' on hand</p>' +
    '<form id="f-mm-edit">' +
    '<div class="grid2"><div class="field"><label>Name</label><input type="text" id="mm-name" value="' + esc(m.name) + '" required /></div>' +
    '<div class="field"><label>Unit</label><input type="text" id="mm-unit" value="' + esc(m.unit) + '" required /></div></div>' +
    '<div class="grid2"><div class="field"><label>Unit Cost (R)</label><input type="number" step="0.01" min="0" id="mm-cost" value="' + m.unit_cost + '" required /></div>' +
    '<div class="field"><label>Low Stock Threshold</label><input type="number" step="0.01" min="0" id="mm-low" value="' + m.low_stock_threshold + '" required /></div></div>' +
    '<div class="field"><label>Category</label><input type="text" id="mm-cat" value="' + esc(m.category || '') + '" /></div>' +
    '<button class="btn sm block" type="submit">Save Changes</button></form>' +
    '<form id="f-mm-stock" style="margin-top:16px">' +
    '<label>Stock Adjustment</label>' +
    '<div class="grid2"><select id="mm-adj-type"><option value="in">Stock In</option><option value="out">Stock Out</option><option value="adjustment">Correction (+/-)</option></select>' +
    '<input type="number" step="0.01" id="mm-adj-qty" placeholder="Quantity" required /></div>' +
    '<input type="text" id="mm-adj-note" placeholder="Note (optional)" style="margin-top:8px" />' +
    '<button class="btn sm dark block" style="margin-top:8px" type="submit">Apply</button></form>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="mm-toggle">' + (m.is_active ? 'Deactivate' : 'Activate') + '</button>' +
    '<button type="button" class="btn ghost" id="mm-close">Close</button></div>'
  );
  document.getElementById('mm-close').onclick = closeModal;
  document.getElementById('mm-toggle').onclick = async function () {
    try { await call('admin_set_material_active', A({ p_material_id: m.id, p_is_active: !m.is_active })); toast('Updated.', 'ok'); closeModal(); loadAdminMaterials(); }
    catch (e2) { toast(friendlyErr(e2), 'err'); }
  };
  document.getElementById('f-mm-edit').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_update_material', A({
        p_material_id: m.id, p_name: document.getElementById('mm-name').value.trim(), p_unit: document.getElementById('mm-unit').value.trim(),
        p_unit_cost: parseFloat(document.getElementById('mm-cost').value), p_low_stock_threshold: parseFloat(document.getElementById('mm-low').value),
        p_category: document.getElementById('mm-cat').value.trim() || null
      }));
      toast('Saved.', 'ok'); closeModal(); loadAdminMaterials();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
  document.getElementById('f-mm-stock').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_stock_adjust', A({
        p_material_id: m.id, p_type: document.getElementById('mm-adj-type').value,
        p_quantity: parseFloat(document.getElementById('mm-adj-qty').value), p_note: document.getElementById('mm-adj-note').value.trim() || null
      }));
      toast('Stock updated.', 'ok'); closeModal(); loadAdminMaterials(); loadAdminDashboard();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

/* ---- deposit requests ---- */
async function loadAdminDeposits() {
  var list = document.getElementById('admin-deposits-list');
  try {
    var rows = await call('admin_list_deposit_requests', A({ p_status: 'pending' }));
    list.innerHTML = (rows && rows.length) ? rows.map(function (r) {
      return '<div class="list-row"><div class="body"><b>' + esc(r.customer_name) + '</b> <span class="muted">' + esc(r.account_number) + '</span>' +
        '<div class="meta">' + fmtR(r.amount) + (r.note ? ' — ' + esc(r.note) : '') + ' — ' + fmtDate(r.requested_at) + '</div></div>' +
        '<div class="stack" style="flex-direction:row;gap:8px"><button class="btn sm" data-id="' + r.id + '" data-act="approve">Approve</button>' +
        '<button class="btn sm danger" data-id="' + r.id + '" data-act="reject">Reject</button></div></div>';
    }).join('') : '<div class="empty">No pending deposit requests.</div>';
    list.querySelectorAll('button[data-act]').forEach(function (btn) {
      btn.onclick = async function () {
        var approve = btn.getAttribute('data-act') === 'approve';
        var note = approve ? null : prompt('Reason for rejection (optional):') || null;
        try {
          await call('admin_review_deposit_request', A({ p_request_id: Number(btn.getAttribute('data-id')), p_approve: approve, p_note: note }));
          toast(approve ? 'Approved.' : 'Rejected.', 'ok'); loadAdminDeposits(); loadAdminDashboard();
        } catch (e2) { toast(friendlyErr(e2), 'err'); }
      };
    });
  } catch (e) { handleAuthErr(e); }
}

/* ---- orders ---- */
async function loadAdminOrders() {
  var list = document.getElementById('admin-orders-list');
  try {
    var status = document.getElementById('admin-orders-status').value || null;
    var rows = await call('admin_list_orders', A({ p_branch_id: S.admin.currentBranchId, p_status: status, p_limit: 100, p_offset: 0 }));
    list.innerHTML = (rows && rows.length) ? rows.map(function (o) {
      return '<div class="list-row"><div class="body"><b>Order #' + o.id + '</b> <span class="badge b-' + o.status + '">' + esc(o.status) + '</span>' +
        ' <span class="muted">' + esc(o.customer_name) + '</span>' +
        '<div class="meta">' + esc(o.description || '') + ' — total ' + fmtR(o.total_cost) + ' — ' + fmtDate(o.created_at) + '</div></div>' +
        '<div class="stack" style="flex-direction:row;gap:8px">' +
        '<button class="btn ghost sm" data-act="view" data-id="' + o.id + '">View</button>' +
        (o.status === 'open' ? '<button class="btn sm" data-act="issue" data-id="' + o.id + '">Issue Material</button>' +
          '<button class="btn ghost sm" data-act="fulfill" data-id="' + o.id + '">Mark Fulfilled</button>' : '') +
        '</div></div>';
    }).join('') : '<div class="empty">No orders found.</div>';
    list.querySelectorAll('button[data-act]').forEach(function (btn) {
      var id = Number(btn.getAttribute('data-id')), act = btn.getAttribute('data-act');
      btn.onclick = function () {
        if (act === 'view') openOrderDetailModal(id);
        else if (act === 'issue') openIssueMaterialModal(id);
        else if (act === 'fulfill') fulfillOrder(id);
      };
    });
  } catch (e) { handleAuthErr(e); }
}

async function fulfillOrder(id) {
  try { await call('admin_fulfill_order', A({ p_order_id: id })); toast('Order fulfilled.', 'ok'); loadAdminOrders(); loadAdminDashboard(); }
  catch (e) { toast(friendlyErr(e), 'err'); }
}

async function openOrderDetailModal(id) {
  var o;
  try { o = await call('admin_order_detail', A({ p_order_id: id })); } catch (e) { return handleAuthErr(e); }
  var mats = (o.materials || []).map(function (m) {
    return '<tr><td>' + esc(m.material_name) + '</td><td class="num">' + m.quantity + '</td><td class="num">' + fmtR(m.unit_cost) + '</td><td class="num">' + fmtR(m.unit_cost * m.quantity) + '</td></tr>';
  }).join('');
  openModal(
    '<h3>Order #' + o.id + '</h3>' +
    '<p class="muted">' + esc(o.customer_name) + ' (' + esc(o.account_number) + ') · ' + esc(o.branch_name) + '</p>' +
    '<p>' + esc(o.description || '') + '</p>' +
    '<span class="badge b-' + o.status + '">' + esc(o.status) + '</span>' +
    '<div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>Material</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Cost</th></tr></thead>' +
    '<tbody>' + (mats || '<tr><td colspan="4" class="empty">No materials issued yet.</td></tr>') + '</tbody></table></div>' +
    '<p class="right" style="font-weight:800;margin-top:10px">Total: ' + fmtR(o.total_cost) + '</p>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="od-close">Close</button></div>'
  );
  document.getElementById('od-close').onclick = closeModal;
}

function openNewOrderModal() {
  openModal(
    '<h3>New Order</h3>' +
    '<div class="field"><label>Find customer (account #, phone, or name)</label>' +
    '<div class="row-between" style="gap:8px"><input type="text" id="no-search" style="flex:1" /><button class="btn ghost sm" id="no-find" type="button">Find</button></div></div>' +
    '<div id="no-results" class="stack" style="margin-bottom:14px"></div>' +
    '<form id="f-new-order">' +
    '<div class="field"><label>Description</label><textarea id="no-desc" placeholder="What is this order for?"></textarea></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="no-cancel">Cancel</button><button type="submit" class="btn" id="no-submit" disabled>Create Order</button></div>' +
    '</form>'
  );
  var selectedCustomer = null;
  document.getElementById('no-cancel').onclick = closeModal;
  document.getElementById('no-find').onclick = async function () {
    var q = document.getElementById('no-search').value.trim();
    if (!q) return;
    try {
      var rows = await call('admin_list_customers', A({ p_search: q, p_limit: 10, p_offset: 0 }));
      var box = document.getElementById('no-results');
      box.innerHTML = (rows && rows.length) ? rows.map(function (c) {
        return '<div class="list-row" data-id="' + c.id + '" data-name="' + esc(c.full_name) + '" style="cursor:pointer"><div class="body">' +
          esc(c.full_name) + ' <span class="muted">' + esc(c.account_number) + '</span></div></div>';
      }).join('') : '<div class="empty">No matches.</div>';
      box.querySelectorAll('.list-row').forEach(function (row) {
        row.onclick = function () {
          selectedCustomer = { id: row.getAttribute('data-id'), name: row.getAttribute('data-name') };
          box.innerHTML = '<div class="list-row"><div class="body">Selected: <b>' + esc(selectedCustomer.name) + '</b></div></div>';
          document.getElementById('no-submit').disabled = false;
        };
      });
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  };
  document.getElementById('f-new-order').addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!selectedCustomer) return;
    try {
      var res = await call('admin_create_order', A({ p_customer_id: selectedCustomer.id, p_branch_id: S.admin.currentBranchId,
        p_description: document.getElementById('no-desc').value.trim() || null }));
      toast('Order #' + res.id + ' created.', 'ok'); closeModal(); loadAdminOrders();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

async function openIssueMaterialModal(orderId) {
  var mats;
  try { mats = await call('admin_list_materials', A({ p_branch_id: S.admin.currentBranchId, p_search: null, p_low_stock_only: false })); }
  catch (e) { return handleAuthErr(e); }
  openModal(
    '<h3>Issue Material — Order #' + orderId + '</h3>' +
    '<form id="f-issue-mat">' +
    '<div class="field"><label>Material</label><select id="im-material" required>' +
    (mats || []).map(function (m) { return '<option value="' + m.id + '">' + esc(m.name) + ' (' + m.quantity_on_hand + ' ' + esc(m.unit) + ' on hand)</option>'; }).join('') +
    '</select></div>' +
    '<div class="field"><label>Quantity</label><input type="number" step="0.01" min="0.01" id="im-qty" required /></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="im-cancel">Cancel</button><button type="submit" class="btn">Issue</button></div>' +
    '</form>'
  );
  document.getElementById('im-cancel').onclick = closeModal;
  document.getElementById('f-issue-mat').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_issue_materials', A({
        p_order_id: orderId, p_material_id: document.getElementById('im-material').value,
        p_quantity: parseFloat(document.getElementById('im-qty').value)
      }));
      toast('Material issued.', 'ok'); closeModal(); loadAdminOrders(); loadAdminDashboard();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

/* ---- transactions / reports ---- */
var adminTxnOffset = 0;
async function loadAdminTransactions(reset) {
  if (reset) { adminTxnOffset = 0; document.querySelector('#admin-txn-table tbody').innerHTML = ''; }
  var type = document.getElementById('admin-txn-type').value || null;
  var from = document.getElementById('admin-txn-from').value, to = document.getElementById('admin-txn-to').value;
  try {
    var rows = await call('admin_list_transactions', A({
      p_branch_id: S.admin.currentBranchId, p_type: type,
      p_from: from ? from + 'T00:00:00' : null, p_to: to ? to + 'T23:59:59' : null,
      p_limit: PAGE_SIZE, p_offset: adminTxnOffset
    }));
    var tbody = document.querySelector('#admin-txn-table tbody');
    if (reset && (!rows || !rows.length)) tbody.innerHTML = '<tr><td colspan="7" class="empty">No transactions found.</td></tr>';
    (rows || []).forEach(function (t) {
      tbody.insertAdjacentHTML('beforeend', '<tr><td>' + fmtDate(t.created_at) + '</td><td>' + esc(t.customer_name) + '</td>' +
        '<td>' + esc(t.branch_name || '') + '</td><td><span class="badge b-' + t.type + '">' + esc(t.type.replace('_', ' ')) + '</span></td>' +
        '<td>' + esc(t.description || '') + '</td>' +
        '<td class="num ' + (t.amount >= 0 ? 'amt-pos' : 'amt-neg') + '">' + (t.amount >= 0 ? '+' : '') + fmtR(t.amount) + '</td>' +
        '<td class="num">' + fmtR(t.balance_after) + '</td></tr>');
    });
    adminTxnOffset += (rows || []).length;
    document.getElementById('btn-admin-txn-more').style.display = (rows && rows.length === PAGE_SIZE) ? '' : 'none';
  } catch (e) { handleAuthErr(e); }
}

/* ---- branches (owner) ---- */
async function loadAdminBranchesTable() {
  var tbody = document.querySelector('#admin-branches-table tbody');
  try {
    var rows = await call('admin_list_branches', A());
    tbody.innerHTML = (rows && rows.length) ? rows.map(function (b) {
      return '<tr><td>' + esc(b.code) + '</td><td>' + esc(b.name) + '</td><td>' + esc(b.address || '') + '</td>' +
        '<td>' + esc(b.phone || '') + '</td><td>' + (b.is_active ? '<span class="badge b-approved">Active</span>' : '<span class="badge b-rejected">Inactive</span>') + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="empty">No branches yet.</td></tr>';
  } catch (e) { handleAuthErr(e); }
}

function openNewBranchModal() {
  openModal(
    '<h3>New Branch</h3>' +
    '<form id="f-new-branch">' +
    '<div class="grid2"><div class="field"><label>Name</label><input type="text" id="nb-name" required /></div>' +
    '<div class="field"><label>Code</label><input type="text" id="nb-code" required /></div></div>' +
    '<div class="field"><label>Address</label><input type="text" id="nb-address" /></div>' +
    '<div class="field"><label>Phone</label><input type="text" id="nb-phone" /></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="nb-cancel">Cancel</button><button type="submit" class="btn">Create</button></div>' +
    '</form>'
  );
  document.getElementById('nb-cancel').onclick = closeModal;
  document.getElementById('f-new-branch').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_create_branch', A({
        p_name: document.getElementById('nb-name').value.trim(), p_code: document.getElementById('nb-code').value.trim(),
        p_address: document.getElementById('nb-address').value.trim() || null, p_phone: document.getElementById('nb-phone').value.trim() || null
      }));
      toast('Branch created.', 'ok'); closeModal();
      var branches = await call('admin_list_branches', A());
      S.admin.branches = branches || [];
      var sel = document.getElementById('admin-branch-switch');
      sel.innerHTML = S.admin.branches.map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + '</option>'; }).join('');
      loadAdminBranchesTable();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}

function openNewStaffModal() {
  openModal(
    '<h3>New Staff Account</h3>' +
    '<form id="f-new-staff">' +
    '<div class="field"><label>Username</label><input type="text" id="ns-user" required /></div>' +
    '<div class="field"><label>Password</label><input type="password" id="ns-pass" required minlength="8" /></div>' +
    '<div class="field"><label>Full name</label><input type="text" id="ns-name" required /></div>' +
    '<div class="grid2"><div class="field"><label>Role</label><select id="ns-role"><option value="staff">Staff</option><option value="owner">Owner</option></select></div>' +
    '<div class="field"><label>Branch</label><select id="ns-branch">' +
    S.admin.branches.map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + '</option>'; }).join('') + '</select></div></div>' +
    '<div class="modal-actions"><button type="button" class="btn ghost" id="ns-cancel">Cancel</button><button type="submit" class="btn">Create</button></div>' +
    '</form>'
  );
  document.getElementById('ns-cancel').onclick = closeModal;
  document.getElementById('f-new-staff').addEventListener('submit', async function (e) {
    e.preventDefault();
    try {
      await call('admin_create_staff', A({
        p_username: document.getElementById('ns-user').value.trim(), p_password: document.getElementById('ns-pass').value,
        p_full_name: document.getElementById('ns-name').value.trim(), p_branch_id: document.getElementById('ns-branch').value,
        p_role: document.getElementById('ns-role').value
      }));
      toast('Staff account created.', 'ok'); closeModal();
    } catch (e2) { toast(friendlyErr(e2), 'err'); }
  });
}
