// Simple Budget Tracker - Current Month Only

// Dates are plain calendar days ("2026-12-10"). Parse and build them in local time:
// new Date("2026-12-10") is midnight UTC, which lands on the wrong day or month in some time zones.
const pad2 = (n) => String(n).padStart(2, '0');
const toDateString = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseLocalDate = (str) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(NaN);
};
// Money is kept to 2 decimals so sums such as 0.1 + 0.2 do not drift.
const roundMoney = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
// Older versions stored text with HTML entities; the page shows text safely, so undo that.
const unescapeEntities = (t) => String(t).replace(/&(lt|gt|amp|quot|#39);/g, (e) => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" }[e]));

// Money in, money out, and money put aside to grow. Investments are not expenses: they leave the balance but are not spent.
const TYPES = ['income', 'expense', 'investment'];
const emptyCustom = () => ({ income: [], expense: [], investment: [] });

// Icons come from the symbol sprite in the page (no icon font to download).
const icon = (name, extra = '') => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', `ic ${extra}`.trim());
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
};

class BudgetTracker {
    constructor() {
        // Initialize all properties first to avoid undefined errors
        this.categoryLookup = {}; // O(1) category lookup cache (Issue #18)
        this.toastTimeout = null; // Track toast timeout for hover-to-keep (Issue #15)
        this.isSubmitting = false; // Prevent duplicate submissions (Issue #10)
        this.editingTransactionId = null; // Track editing state for safe edits (Issue #20)
        this.currentView = 'chart';
        this.categoryChart = null;

        // Now load data (these may call methods that use the above properties)
        this.transactions = this.loadTransactions();
        this.currentFilter = this.loadFilter(); // Persist filter state (Issue #17)

        this.defaultCategories = {
            income: [
                { value: 'salary', label: '💼 Salary' },
                { value: 'freelance', label: '💻 Freelance' },
                { value: 'business', label: '🏢 Business' },
                { value: 'investment', label: '📈 Investment' },
                { value: 'other_income', label: '💰 Other' }
            ],
            investment: [
                { value: 'mutual_funds', label: '📊 Mutual funds' },
                { value: 'stocks', label: '📈 Stocks' },
                { value: 'fixed_deposit', label: '🏦 FD / RD' },
                { value: 'retirement', label: '🧓 Retirement (NPS, EPF, PPF)' },
                { value: 'gold', label: '🪙 Gold' },
                { value: 'other_investment', label: '💼 Other' }
            ],
            expense: [
                { value: 'food', label: '🍽️ Food' },
                { value: 'transport', label: '🚗 Transport' },
                { value: 'shopping', label: '🛍️ Shopping' },
                { value: 'entertainment', label: '🎬 Entertainment' },
                { value: 'bills', label: '⚡ Bills' },
                { value: 'housing', label: '🏠 Housing' },
                { value: 'parents', label: '👨‍👩‍👦 Parents' },
                { value: 'medical', label: '🏥 Medical' },
                { value: 'emi', label: '💳 EMI' },
                { value: 'debt', label: '💸 Debt' },
                { value: 'other_expense', label: '📝 Others' }
            ]
        };

        this.customCategories = this.loadCustomCategories();
        this.categories = this.mergeCategories();

        this.init();
    }

    init() {
        this.setupEventListeners();
        this.setupTransactionListeners(); // Event delegation for transactions (Issue #1)
        this.setupCustomCategoryListeners(); // Event delegation for custom categories (Issue #1)
        this.populateCategories();
        this.setTodayDate();
        this.render();
    }

    setupEventListeners() {
        // Form submission
        document.getElementById('transaction-form').addEventListener('submit', (e) => {
            e.preventDefault();
            this.addTransaction();
        });

        // Type change - update categories
        document.querySelectorAll('input[name="type"]').forEach(radio => {
            radio.addEventListener('change', () => this.populateCategories());
        });

        // Handle category selection (including custom category) - with null check (Issue #7)
        const categorySelect = document.getElementById('category');
        if (categorySelect) {
            categorySelect.addEventListener('change', (e) => {
                if (e.target.value === '__add_custom__') {
                    const checkedType = document.querySelector('input[name="type"]:checked');
                    const type = checkedType ? checkedType.value : 'expense';
                    this.showAddCategoryDialog(type);
                    e.target.value = '';
                }
            });
        }

        // View toggle buttons - with ARIA state updates (Issue #11)
        document.querySelectorAll('.view-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                document.querySelectorAll('.view-btn').forEach(b => {
                    b.classList.remove('active');
                    b.setAttribute('aria-pressed', 'false');
                });
                e.target.classList.add('active');
                e.target.setAttribute('aria-pressed', 'true');
                this.currentView = e.target.dataset.view;
                this.toggleCategoryView();
            });
        });

        // Filter buttons - persist selection with ARIA states (Issue #17, #11)
        document.querySelectorAll('.filter-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                document.querySelectorAll('.filter-btn').forEach(b => {
                    b.classList.remove('active');
                    b.setAttribute('aria-pressed', 'false');
                });
                e.target.classList.add('active');
                e.target.setAttribute('aria-pressed', 'true');
                this.currentFilter = e.target.dataset.filter;
                this.saveFilter();
                this.renderTransactions();
            });
        });

        // Restore filter button state on load
        const activeFilter = document.querySelector(`.filter-btn[data-filter="${this.currentFilter}"]`);
        if (activeFilter) {
            document.querySelectorAll('.filter-btn').forEach(b => {
                b.classList.remove('active');
                b.setAttribute('aria-pressed', 'false');
            });
            activeFilter.classList.add('active');
            activeFilter.setAttribute('aria-pressed', 'true');
        }

        // Cancel an edit (button or Escape)
        document.getElementById('cancel-edit')?.addEventListener('click', () => this.cancelEdit());
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.editingTransactionId) this.cancelEdit();
        });

        // Clear all data
        document.getElementById('clear-all').addEventListener('click', () => {
            if (confirm('Are you sure you want to clear all data? This cannot be undone.')) {
                this.setEditing(null);
                this.transactions = [];
                this.saveTransactions();
                this.render();
                this.showToast('All data cleared', 'success');
            }
        });
    }

    populateCategories() {
        const checkedType = document.querySelector('input[name="type"]:checked');
        const type = checkedType ? checkedType.value : 'expense';
        const select = document.getElementById('category');
        if (!select) return;

        // Clear and add default option
        select.replaceChildren();
        const defaultOption = document.createElement('option');
        defaultOption.value = '';
        defaultOption.textContent = 'Select Category';
        select.appendChild(defaultOption);

        this.categories[type].forEach(cat => {
            const option = document.createElement('option');
            option.value = cat.value;
            option.textContent = cat.label;
            select.appendChild(option);
        });

        // Add separator and custom category option
        if (this.categories[type].length > 0) {
            const separator = document.createElement('option');
            separator.disabled = true;
            separator.textContent = '──────────────';
            select.appendChild(separator);
        }

        const addCustom = document.createElement('option');
        addCustom.value = '__add_custom__';
        addCustom.textContent = '➕ Add Custom Category';
        select.appendChild(addCustom);
    }

    setTodayDate() {
        const dateInput = document.getElementById('date');
        if (dateInput) {
            dateInput.value = toDateString(new Date());
        }
    }

    addTransaction() {
        // Prevent duplicate submissions (Issue #10)
        if (this.isSubmitting) return;

        const formData = new FormData(document.getElementById('transaction-form'));
        const type = formData.get('type');
        const amount = parseFloat(formData.get('amount'));
        const description = formData.get('description');
        const category = formData.get('category');
        const date = formData.get('date');

        // Validation - fixed to allow $0 amounts (Issue #8)
        if (!Number.isFinite(amount) || amount < 0 || !category || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
            this.showToast('Please fill all required fields', 'error');
            return;
        }

        // Validate type is valid (Issue #28)
        if (!TYPES.includes(type)) {
            this.showToast('Invalid transaction type', 'error');
            return;
        }

        this.isSubmitting = true;
        const submitBtn = document.querySelector('.btn-primary');
        if (submitBtn) submitBtn.disabled = true;

        // Create transaction
        const text = String(description || '').trim().slice(0, 120);
        const transaction = {
            id: newId(),
            type,
            amount: roundMoney(amount),
            description: text || this.getCategoryLabel(type, category),
            category,
            date,
            createdAt: new Date().toISOString()
        };

        // Saving an edit replaces the original in place (same id, same created time, same position)
        const editingIndex = this.editingTransactionId
            ? this.transactions.findIndex(t => t.id === this.editingTransactionId)
            : -1;
        if (editingIndex >= 0) {
            const original = this.transactions[editingIndex];
            transaction.id = original.id;
            transaction.createdAt = original.createdAt || transaction.createdAt;
            this.transactions[editingIndex] = transaction;
        } else {
            this.transactions.unshift(transaction);
        }
        this.setEditing(null);
        this.saveTransactions();
        this.render();

        // Reset form but preserve the type selection
        const currentType = type;
        document.getElementById('transaction-form').reset();
        this.setTodayDate();
        const typeRadio = document.querySelector(`input[name="type"][value="${currentType}"]`);
        if (typeRadio) typeRadio.checked = true;
        this.populateCategories();

        this.showToast(editingIndex >= 0 ? 'Transaction updated' : 'Transaction added!', 'success');

        // Re-enable submission after a short delay
        setTimeout(() => {
            this.isSubmitting = false;
            if (submitBtn) submitBtn.disabled = false;
        }, 300);
    }

    // Text is stored as typed and always shown with textContent, which cannot run markup.
    // (Escaping it on the way in made "Fish & chips" appear as "Fish &amp; chips".)

    editTransaction(id) {
        const transaction = this.transactions.find(t => t.id === id);
        if (!transaction) return;

        // The original stays in the list until the edit is saved; Cancel (or Escape) leaves it untouched.
        this.setEditing(id);
        const editData = { ...transaction };

        // Populate form with null checks
        const typeRadio = document.querySelector(`input[name="type"][value="${transaction.type}"]`);
        if (typeRadio) typeRadio.checked = true;

        // Populate categories and then set values using requestAnimationFrame (Issue #3 - race condition fix)
        this.populateCategories();

        // Use requestAnimationFrame for reliable DOM update timing
        requestAnimationFrame(() => {
            const amountInput = document.getElementById('amount');
            const descInput = document.getElementById('description');
            const categorySelect = document.getElementById('category');
            const dateInput = document.getElementById('date');

            if (amountInput) amountInput.value = editData.amount;
            if (descInput) descInput.value = editData.description;
            if (categorySelect) categorySelect.value = editData.category;
            if (dateInput) dateInput.value = editData.date;
        });

        // Scroll to form
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    // Start or stop editing: the form shows which entry is being changed and offers Cancel.
    setEditing(id) {
        this.editingTransactionId = id;
        const submit = document.querySelector('.btn-primary');
        const cancel = document.getElementById('cancel-edit');
        if (submit) submit.replaceChildren(icon(id ? 'check-circle' : 'plus-circle'), document.createTextNode(id ? ' Save changes' : ' Add transaction'));
        if (cancel) cancel.hidden = !id;
    }

    cancelEdit() {
        this.setEditing(null);
        document.getElementById('transaction-form').reset();
        this.setTodayDate();
        this.populateCategories();
    }

    deleteTransaction(id, silent = false) {
        if (this.editingTransactionId === id) this.cancelEdit();
        this.transactions = this.transactions.filter(t => t.id !== id);
        this.saveTransactions();
        this.render();

        if (!silent) {
            this.showToast('Transaction deleted', 'success');
        }
    }

    getCurrentMonthTransactions() {
        const now = new Date();
        const currentMonth = now.getMonth();
        const currentYear = now.getFullYear();

        return this.transactions.filter(t => {
            const tDate = parseLocalDate(t.date);
            return tDate.getMonth() === currentMonth && tDate.getFullYear() === currentYear;
        });
    }

    render() {
        this.updateSummary();
        this.renderCategories();
        this.renderCategoryChart();
        this.renderTransactions();
        this.renderCustomCategories();
    }

    toggleCategoryView() {
        const chartContainer = document.getElementById('category-chart-container');
        const listContainer = document.getElementById('category-breakdown');
        if (!chartContainer || !listContainer) return;

        if (this.currentView === 'chart') {
            chartContainer.style.display = 'block';
            listContainer.style.display = 'none';
        } else {
            chartContainer.style.display = 'none';
            listContainer.style.display = 'flex';
        }
    }

    updateSummary() {
        const monthTransactions = this.getCurrentMonthTransactions();

        const income = monthTransactions
            .filter(t => t.type === 'income')
            .reduce((sum, t) => roundMoney(sum + t.amount), 0);

        const expenses = monthTransactions
            .filter(t => t.type === 'expense')
            .reduce((sum, t) => roundMoney(sum + t.amount), 0);

        const invested = monthTransactions
            .filter(t => t.type === 'investment')
            .reduce((sum, t) => roundMoney(sum + t.amount), 0);

        // Balance is what is left in hand: money in, less money spent, less money put into investments.
        const balance = roundMoney(income - expenses - invested);
        const investedEl = document.getElementById('total-invested');
        if (investedEl) investedEl.textContent = this.formatCurrency(invested);

        const incomeEl = document.getElementById('total-income');
        const expensesEl = document.getElementById('total-expenses');
        const balanceEl = document.getElementById('balance');

        if (incomeEl) incomeEl.textContent = this.formatCurrency(income);
        if (expensesEl) expensesEl.textContent = this.formatCurrency(expenses);
        if (balanceEl) balanceEl.textContent = this.formatCurrency(balance);
    }

    renderCategories() {
        const monthTransactions = this.getCurrentMonthTransactions();
        const container = document.getElementById('category-breakdown');
        if (!container) return;

        if (monthTransactions.length === 0) {
            this.showEmptyMessage(container, 'No transactions yet');
            return;
        }

        // Group by category
        const categoryTotals = {};
        monthTransactions.forEach(t => {
            const key = `${t.type}-${t.category}`;
            if (!categoryTotals[key]) {
                categoryTotals[key] = {
                    type: t.type,
                    category: t.category,
                    amount: 0
                };
            }
            categoryTotals[key].amount = roundMoney(categoryTotals[key].amount + t.amount);
        });

        // Sort by amount (descending)
        const sorted = Object.values(categoryTotals).sort((a, b) => b.amount - a.amount);

        // Use safe DOM construction
        container.replaceChildren();
        sorted.forEach(cat => {
            const item = document.createElement('div');
            item.className = `category-item ${cat.type}-category`;

            const name = document.createElement('span');
            name.className = 'category-name';
            name.textContent = this.getCategoryLabel(cat.type, cat.category);

            const amount = document.createElement('span');
            amount.className = 'category-amount';
            amount.textContent = this.formatCurrency(cat.amount);

            item.appendChild(name);
            item.appendChild(amount);
            container.appendChild(item);
        });
    }

    renderCategoryChart() {
        const monthTransactions = this.getCurrentMonthTransactions();
        let canvas = document.getElementById('category-chart');
        const container = document.getElementById('category-chart-container');
        if (!container) return;

        if (monthTransactions.length === 0) {
            this.showEmptyMessage(container, 'No transactions yet');
            if (this.categoryChart) {
                this.categoryChart.destroy();
                this.categoryChart = null;
            }
            return;
        }

        // Ensure canvas is present using safe DOM construction
        if (!canvas) {
            container.replaceChildren();
            canvas = document.createElement('canvas');
            canvas.id = 'category-chart';
            container.appendChild(canvas);
        }

        // Group by category
        const categoryTotals = {};
        monthTransactions.forEach(t => {
            const key = `${t.type}-${t.category}`;
            if (!categoryTotals[key]) {
                categoryTotals[key] = {
                    type: t.type,
                    category: t.category,
                    amount: 0
                };
            }
            categoryTotals[key].amount = roundMoney(categoryTotals[key].amount + t.amount);
        });

        // Sort by amount (descending)
        const sorted = Object.values(categoryTotals).sort((a, b) => b.amount - a.amount);

        // Prepare chart data - optimized to avoid O(n²) filtering (Issue #5)
        const labels = sorted.map(cat => this.getCategoryLabel(cat.type, cat.category));
        const data = sorted.map(cat => cat.amount);

        // Pre-compute income/expense counts and indices for O(n) performance
        const base = { income: '#22c55e', expense: '#ef4444', investment: '#3b82f6' };
        const counts = {}, seen = {};
        sorted.forEach(c => { counts[c.type] = (counts[c.type] || 0) + 1; });
        const backgroundColors = sorted.map(cat => {
            seen[cat.type] = (seen[cat.type] || 0) + 1;
            return this.generateColorShades(base[cat.type] || '#94a3b8', seen[cat.type] - 1, counts[cat.type]);
        });

        // Destroy previous chart if exists (Issue #19 - prevent memory leak)
        if (this.categoryChart) {
            this.categoryChart.destroy();
            this.categoryChart = null;
        }

        // Create new chart with error handling (Issue #6)
        try {
            const chartCanvas = document.getElementById('category-chart');
            if (!chartCanvas) {
                console.error('Chart canvas not found');
                return;
            }

            const ctx = chartCanvas.getContext('2d');
            if (!ctx) {
                console.error('Could not get 2d context');
                return;
            }

            // Check if Chart.js is available
            if (typeof Chart === 'undefined') {
                console.error('Chart.js not loaded');
                this.showEmptyMessage(container, 'Chart unavailable');
                return;
            }

            this.categoryChart = new Chart(ctx, {
                type: 'pie',
                data: {
                    labels: labels,
                    datasets: [{
                        data: data,
                        backgroundColor: backgroundColors,
                        borderColor: this.themeColor('--ek-panel', '#0f172a'),
                        borderWidth: 2
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: true,
                    plugins: {
                        legend: {
                            position: 'bottom',
                            labels: {
                                color: this.themeColor('--ek-text', '#f1f5f9'),
                                padding: 15,
                                font: {
                                    size: 12
                                }
                            }
                        },
                        tooltip: {
                            callbacks: {
                                label: (context) => {
                                    const label = context.label || '';
                                    const value = this.formatCurrency(context.parsed);
                                    const total = context.dataset.data.reduce((a, b) => a + b, 0);
                                    const percentage = ((context.parsed / total) * 100).toFixed(1);
                                    return `${label}: ${value} (${percentage}%)`;
                                }
                            }
                        }
                    }
                }
            });
        } catch (e) {
            console.error('Error creating chart:', e);
            this.showEmptyMessage(container, 'Error loading chart');
        }
    }

    // Chart colours follow the page theme (light or dark) instead of fixed values.
    themeColor(name, fallback) {
        const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return value || fallback;
    }

    // Safe method to show empty/error messages (Issue #1 - XSS prevention)
    showEmptyMessage(container, message) {
        const p = document.createElement('p');
        p.className = 'empty-message';
        p.textContent = message;
        container.replaceChildren(p);
    }

    generateColorShades(baseColor, index, total) {
        // Generate different shades of the base color
        const colors = {
            '#22c55e': [
                '#22c55e',
                '#16a34a',
                '#15803d',
                '#14532d',
                '#4ade80',
                '#86efac'
            ],
            '#3b82f6': [
                '#3b82f6',
                '#2563eb',
                '#1d4ed8',
                '#1e3a8a',
                '#60a5fa',
                '#93c5fd'
            ],
            '#ef4444': [
                '#ef4444',
                '#dc2626',
                '#b91c1c',
                '#991b1b',
                '#f87171',
                '#fca5a5'
            ]
        };

        const colorArray = colors[baseColor] || [baseColor];
        return colorArray[index % colorArray.length];
    }

    renderTransactions() {
        const monthTransactions = this.getCurrentMonthTransactions();
        const container = document.getElementById('transaction-list');
        if (!container) return;

        // Apply filter
        let filtered = monthTransactions;
        if (this.currentFilter !== 'all') {
            filtered = monthTransactions.filter(t => t.type === this.currentFilter);
        }

        // Sort by date (newest first)
        filtered = [...filtered].sort((a, b) => (b.date < a.date ? -1 : b.date > a.date ? 1 : 0));

        if (filtered.length === 0) {
            const message = this.currentFilter === 'all'
                ? 'No transactions yet. Add your first transaction above!'
                : `No ${this.currentFilter} transactions this month`;
            this.showEmptyMessage(container, message);
            return;
        }

        // Use safe DOM construction instead of innerHTML with onclick (Issue #1 - XSS fix)
        container.replaceChildren();
        filtered.forEach(t => {
            const item = document.createElement('div');
            item.className = `transaction-item ${t.type}-transaction`;
            item.dataset.id = t.id;

            const info = document.createElement('div');
            info.className = 'transaction-info';

            const main = document.createElement('div');
            main.className = 'transaction-main';

            const typeIcon = icon({ income: 'arrow-up-circle', expense: 'arrow-down-circle', investment: 'trend' }[t.type] || 'wallet', 'transaction-icon');

            const desc = document.createElement('span');
            desc.className = 'transaction-description';
            desc.textContent = t.description;

            main.appendChild(typeIcon);
            main.appendChild(desc);

            const details = document.createElement('div');
            details.className = 'transaction-details';
            details.textContent = `${this.formatDate(t.date)} • ${this.getCategoryLabel(t.type, t.category)}`;

            info.appendChild(main);
            info.appendChild(details);

            const actions = document.createElement('div');
            actions.className = 'transaction-actions';

            const amount = document.createElement('span');
            amount.className = 'transaction-amount';
            amount.textContent = this.formatCurrency(t.amount);

            const editBtn = document.createElement('button');
            editBtn.className = 'btn-icon btn-edit';
            editBtn.title = 'Edit';
            editBtn.setAttribute('aria-label', 'Edit transaction');
            editBtn.dataset.action = 'edit';
            editBtn.dataset.id = t.id;

            const editIcon = icon('pencil');
            editBtn.appendChild(editIcon);

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'btn-icon btn-delete';
            deleteBtn.title = 'Delete';
            deleteBtn.setAttribute('aria-label', 'Delete transaction');
            deleteBtn.dataset.action = 'delete';
            deleteBtn.dataset.id = t.id;

            const deleteIcon = icon('trash');
            deleteBtn.appendChild(deleteIcon);

            actions.appendChild(amount);
            actions.appendChild(editBtn);
            actions.appendChild(deleteBtn);

            item.appendChild(info);
            item.appendChild(actions);
            container.appendChild(item);
        });
    }

    // Setup event delegation for transaction actions (Issue #1 - XSS fix)
    setupTransactionListeners() {
        const container = document.getElementById('transaction-list');
        if (!container) return;

        container.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;

            const action = btn.dataset.action;
            const id = btn.dataset.id;

            if (action === 'edit') {
                this.editTransaction(id);
            } else if (action === 'delete') {
                this.deleteTransaction(id);
            }
        });
    }

    getCategoryLabel(type, category) {
        // Use cached lookup for O(1) performance (Issue #18)
        const key = `${type}-${category}`;
        if (this.categoryLookup[key] !== undefined) {
            return this.categoryLookup[key];
        }
        const cat = this.categories[type]?.find(c => c.value === category);
        // A deleted custom category leaves its id behind; show a readable name, not the raw id.
        const label = cat ? cat.label : (String(category).startsWith('custom_') ? 'Deleted category' : category);
        this.categoryLookup[key] = label;
        return label;
    }

    // Clear category lookup cache when categories change
    clearCategoryCache() {
        this.categoryLookup = {};
    }

    formatCurrency(amount) {
        const sign = amount < 0 ? '-' : '';
        return sign + '₹' + Math.abs(amount).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    formatDate(dateStr) {
        const date = parseLocalDate(dateStr);
        const today = new Date();
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);

        if (date.toDateString() === today.toDateString()) {
            return 'Today';
        } else if (date.toDateString() === yesterday.toDateString()) {
            return 'Yesterday';
        } else {
            return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
        }
    }

    showToast(message, type = 'success') {
        const toast = document.getElementById('toast');
        if (!toast) return;

        toast.textContent = message;
        toast.className = `toast show ${type}`;

        // Clear existing timeout (Issue #15)
        if (this.toastTimeout) {
            clearTimeout(this.toastTimeout);
        }

        // Setup hover-to-keep functionality (Issue #15)
        const hideToast = () => {
            toast.className = 'toast';
        };

        // Add hover listeners to pause auto-hide
        const pauseHide = () => {
            if (this.toastTimeout) {
                clearTimeout(this.toastTimeout);
                this.toastTimeout = null;
            }
        };

        const resumeHide = () => {
            this.toastTimeout = setTimeout(hideToast, 1500);
        };

        toast.onmouseenter = pauseHide;
        toast.onmouseleave = resumeHide;

        // Auto-hide after 3 seconds if not hovered
        this.toastTimeout = setTimeout(hideToast, 3000);
    }

    loadTransactions() {
        try {
            const data = localStorage.getItem('budget-transactions');
            if (!data) return [];
            const parsed = JSON.parse(data);
            if (!Array.isArray(parsed)) throw new Error('saved data is not a list');
            // Keep only well-formed entries so one bad record cannot break the page.
            const valid = parsed.filter(t => t && typeof t === 'object'
                && TYPES.includes(t.type)
                && Number.isFinite(Number(t.amount))
                && !Number.isNaN(parseLocalDate(t.date).getTime()));
            return valid.map(t => ({
                ...t,
                id: String(t.id ?? newId()),
                amount: roundMoney(Number(t.amount)),
                description: unescapeEntities(t.description || '')
            }));
        } catch (e) {
            console.error('Error loading transactions:', e);
            // Keep the unreadable text under another key instead of letting the next save overwrite it.
            try { localStorage.setItem('budget-transactions-unreadable', localStorage.getItem('budget-transactions') || ''); } catch (_) { /* nothing more to do */ }
            this.showToast('Saved data could not be read. A copy was kept; starting fresh.', 'error');
            return [];
        }
    }

    saveTransactions() {
        try {
            localStorage.setItem('budget-transactions', JSON.stringify(this.transactions));
        } catch (e) {
            console.error('Error saving transactions:', e);
            this.showToast('Error saving data', 'error');
        }
    }

    loadCustomCategories() {
        try {
            const data = localStorage.getItem('budget-custom-categories');
            if (!data) return emptyCustom();
            const parsed = JSON.parse(data);
            // Validate structure (lists saved before investments existed have no investment list)
            if (parsed && Array.isArray(parsed.income) && Array.isArray(parsed.expense)) {
                return { ...emptyCustom(), ...parsed, investment: Array.isArray(parsed.investment) ? parsed.investment : [] };
            }
            return emptyCustom();
        } catch (e) {
            console.error('Error loading custom categories:', e);
            return emptyCustom();
        }
    }

    loadFilter() {
        try {
            const filter = localStorage.getItem('budget-filter');
            return ['all', ...TYPES].includes(filter) ? filter : 'all';
        } catch (e) {
            return 'all';
        }
    }

    saveFilter() {
        try {
            localStorage.setItem('budget-filter', this.currentFilter);
        } catch (e) {
            // Silent fail for non-critical preference
        }
    }

    saveCustomCategories() {
        try {
            localStorage.setItem('budget-custom-categories', JSON.stringify(this.customCategories));
        } catch (e) {
            console.error('Error saving categories:', e);
            this.showToast('Error saving categories', 'error');
        }
    }

    mergeCategories() {
        // Clear category lookup cache when merging (Issue #18)
        this.clearCategoryCache();
        return {
            income: [...this.defaultCategories.income, ...this.customCategories.income],
            expense: [...this.defaultCategories.expense, ...this.customCategories.expense],
            investment: [...this.defaultCategories.investment, ...this.customCategories.investment]
        };
    }

    addCustomCategory(type, label) {
        const value = label.toLowerCase().replace(/[^a-z0-9]/g, '_');
        const emoji = { income: '💵', expense: '💸', investment: '📌' }[type] || '🏷️';

        const newCategory = {
            value: `custom_${value}_${Date.now()}`,
            label: `${emoji} ${label}`,
            custom: true
        };

        this.customCategories[type].push(newCategory);
        this.saveCustomCategories();
        this.categories = this.mergeCategories();
        this.populateCategories();
        this.render();
        this.showToast(`Category "${label}" added!`, 'success');
    }

    deleteCustomCategory(type, value) {
        this.customCategories[type] = this.customCategories[type].filter(c => c.value !== value);
        this.saveCustomCategories();
        this.categories = this.mergeCategories();
        this.populateCategories();
        this.render();
        this.showToast('Category deleted', 'success');
    }

    showAddCategoryDialog(type) {
        const categoryName = prompt(`Enter new ${type} category name:`);
        if (categoryName && categoryName.trim()) {
            const trimmedName = categoryName.trim();

            // Validate category name length (Issue #9 - prevent long names breaking layout)
            if (trimmedName.length > 30) {
                this.showToast('Category name too long (max 30 characters)', 'error');
                return;
            }

            // Check if category already exists using exact match (Issue #27)
            const normalizedName = trimmedName.toLowerCase();
            const exists = this.categories[type].some(c => {
                // Extract the name part after emoji if present
                const labelText = c.label.replace(/^[\p{Emoji}\s]+/u, '').toLowerCase();
                return labelText === normalizedName;
            });

            if (exists) {
                this.showToast('Category already exists', 'error');
                return;
            }
            this.addCustomCategory(type, trimmedName);
        }
    }

    renderCustomCategories() {
        const container = document.getElementById('custom-categories-list');
        const section = document.getElementById('manage-categories-section');
        if (!container || !section) return;

        const allCustomCategories = [
            ...TYPES.flatMap(type => this.customCategories[type].map(c => ({ ...c, type })))
        ];

        if (allCustomCategories.length === 0) {
            section.style.display = 'none';
            return;
        }

        section.style.display = 'block';

        // Use safe DOM construction (Issue #1 - XSS fix)
        container.replaceChildren();
        allCustomCategories.forEach(cat => {
            const item = document.createElement('div');
            item.className = 'custom-category-item';

            const info = document.createElement('div');
            info.className = 'custom-category-info';

            const label = document.createElement('span');
            label.className = 'custom-category-label';
            label.textContent = cat.label;

            const typeSpan = document.createElement('span');
            typeSpan.className = `custom-category-type ${cat.type}`;
            typeSpan.textContent = cat.type;

            info.appendChild(label);
            info.appendChild(typeSpan);

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'btn-delete-category';
            deleteBtn.setAttribute('aria-label', `Delete ${cat.label} category`);
            deleteBtn.dataset.action = 'delete-category';
            deleteBtn.dataset.type = cat.type;
            deleteBtn.dataset.value = cat.value;

            const deleteIcon = icon('trash');
            deleteBtn.appendChild(deleteIcon);
            deleteBtn.appendChild(document.createTextNode(' Delete'));

            item.appendChild(info);
            item.appendChild(deleteBtn);
            container.appendChild(item);
        });
    }

    // Setup event delegation for custom category actions (Issue #1 - XSS fix)
    setupCustomCategoryListeners() {
        const container = document.getElementById('custom-categories-list');
        if (!container) return;

        container.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action="delete-category"]');
            if (!btn) return;

            const type = btn.dataset.type;
            const value = btn.dataset.value;

            if (type && value) {
                this.deleteCustomCategory(type, value);
            }
        });
    }
}

// Start once the page and the deferred Chart.js script are ready.
document.addEventListener('DOMContentLoaded', () => {
    window.budgetTracker = new BudgetTracker();
    // Redraw the chart when the theme is switched so its text and edges stay readable.
    new MutationObserver(() => window.budgetTracker.renderCategoryChart())
        .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});
