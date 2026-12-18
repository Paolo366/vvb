/* ============================================================================
 *  SILENCES INTERDIT — Logique JavaScript commune
 *  Fichier : script.js
 * ----------------------------------------------------------------------------
 *  JavaScript vanilla + @supabase/supabase-js (CDN). Aucun framework.
 *  Déployé sur Netlify (fichiers statiques).
 *
 *  Toutes les fonctions sont encapsulées dans une IIFE et vérifient l'existence
 *  des éléments avant de s'exécuter : le script ne lève jamais d'erreur sur une
 *  page où les éléments concernés ne sont pas présents.
 *
 *  CONFIGURATION : remplace SUPABASE_URL et SUPABASE_ANON_KEY ci-dessous par
 *  les valeurs de ton projet Supabase (Settings → API).
 *
 *  Sommaire :
 *    0.  Configuration + initialisation du client Supabase
 *    1.  Utilitaires (échappement HTML, dates, erreurs)
 *    2.  Accès aux données (getStories, getStory, getSiteSettings, getPayments)
 *    3.  Authentification (login, logout, isLoggedIn, requireAuth)
 *    4.  Fonctions admin (CRUD histoires + uploads Storage)
 *    5.  Rendu de l'accueil (index.html)
 *    6.  Rendu d'une histoire (story.html) + logique premium / paiement
 *    7.  Animations (fade-in scroll, parallaxe hero)
 *    8.  Modale de confirmation de suppression
 *    9.  Aperçu d'image avant upload (FileReader)
 *    10. Validation côté client des formulaires
 *    11. Compteur de caractères
 *    12. Menu mobile + onglets admin
 *    13. Spécifique admin (tableau, formulaires, logout)
 * ============================================================================ */

(function () {
    'use strict';

    /* ======================================================================
     *  0. CONFIGURATION + INITIALISATION SUPABASE
     * ====================================================================== */

    // ⚠️ REMPLACE CES VALEURS par celles de ton projet Supabase.
    var SUPABASE_URL = 'https://qmnwzefxmdphoglulctf.supabase.co';
    var SUPABASE_ANON_KEY = 'sb_publishable_1m2ASGC0RsxnHF95k64MfA_vNWOVnWH';

    var BUCKET_COVERS = 'covers';
    var BUCKET_SITE = 'site-assets';

    var sb = null;

    function initSupabase() {
        if (typeof window !== 'undefined' && window.supabase && window.supabase.createClient) {
            sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
                auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
            });
            return Promise.resolve(sb);
        }
        return import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm').then(function (mod) {
            sb = mod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
                auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
            });
            return sb;
        }).catch(function () {
            console.error('Impossible de charger le SDK Supabase.');
            return null;
        });
    }

    /* ======================================================================
     *  1. UTILITAIRES
     * ====================================================================== */

    /** Échappe le HTML pour prévenir les injections XSS. */
    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        var div = document.createElement('div');
        div.textContent = String(str);
        return div.innerHTML;
    }

    /** Convertit un texte avec \n\n en paragraphs HTML échappés. */
    function storyToHtml(text) {
        if (!text) return '';
        return String(text)
            .split(/\n\n+/)
            .map(function (p) { return '<p>' + escapeHtml(p).replace(/\n/g, '<br>') + '</p>'; })
            .join('');
    }

    /** Formate une date ISO en format lisible français. */
    function formatDate(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    }

    /** Formate une taille de fichier (Ko / Mo). */
    function formatFileSize(bytes) {
        if (bytes < 1024) return bytes + ' octets';
        if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' Ko';
        return (bytes / 1048576).toFixed(2) + ' Mo';
    }

    /** Valide un email. */
    function isValidEmail(value) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
    }

    /** Extrait un paramètre GET de l'URL. */
    function getQueryParam(name) {
        var params = new URLSearchParams(window.location.search);
        return params.get(name);
    }

    /** Gère les erreurs Supabase : retourne un message lisible. */
    function supabaseError(err) {
        if (!err) return 'Une erreur inconnue est survenue.';
        if (typeof err === 'string') return err;
        if (err.message) return err.message;
        return 'Une erreur est survenue.';
    }

    /* ======================================================================
     *  2. ACCÈS AUX DONNÉES
     * ====================================================================== */

    function getStories() {
        return sb.from('stories')
            .select('id, title, summary, cover_url, is_premium, created_at')
            .order('created_at', { ascending: false });
    }

    function getStory(id) {
        return sb.from('stories').select('*').eq('id', id).maybeSingle();
    }

    function getSiteSettings() {
        return sb.from('site_settings').select('*').limit(1).maybeSingle();
    }

    function updateSettings(settings) {
        return sb.from('site_settings').update(settings).eq('id', 1);
    }

    /** Récupère les paiements réussis pour une histoire, filtrés par les
     *  transaction_id mémorisés localement après retour Chariow. */
    function getPaymentsForStory(storyId) {
        var txIds = getLocalTransactionIds();
        if (!txIds.length) return Promise.resolve({ data: [], error: null });
        return sb.from('payments')
            .select('transaction_id, story_id, status')
            .eq('story_id', storyId)
            .eq('status', 'success')
            .in('transaction_id', txIds);
    }

    function getLocalTransactionIds() {
        try {
            var raw = localStorage.getItem('si_paid_tx');
            return raw ? JSON.parse(raw) : [];
        } catch (e) { return []; }
    }

    function addLocalTransactionId(txId) {
        if (!txId) return;
        try {
            var list = getLocalTransactionIds();
            if (list.indexOf(txId) === -1) {
                list.push(txId);
                localStorage.setItem('si_paid_tx', JSON.stringify(list));
            }
        } catch (e) { /* localStorage indisponible */ }
    }

    /* ======================================================================
     *  3. AUTHENTIFICATION
     * ====================================================================== */

    function login(email, password) {
        return sb.auth.signInWithPassword({ email: email, password: password });
    }

    function logout() {
        return sb.auth.signOut();
    }

    function getSession() {
        return sb.auth.getSession().then(function (r) { return r.data.session; });
    }

    function isLoggedIn() {
        return getSession().then(function (s) { return !!s; });
    }

    function requireAuth() {
        return isLoggedIn().then(function (ok) {
            if (!ok) {
                window.location.href = 'login.html';
                return false;
            }
            return true;
        });
    }

    /* ======================================================================
     *  4. FONCTIONS ADMIN (CRUD + Storage)
     * ====================================================================== */

    function addStory(story) {
        return sb.from('stories').insert(story).select().single();
    }

    function updateStory(id, patch) {
        return sb.from('stories').update(patch).eq('id', id).select().single();
    }

    function deleteStory(id) {
        return sb.from('stories').delete().eq('id', id);
    }

    function uploadCover(file, storyId) {
        var ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
        var path = 'cover_' + storyId + '_' + Date.now() + '.' + ext;
        return sb.storage.from(BUCKET_COVERS)
            .upload(path, file, { contentType: file.type, upsert: true })
            .then(function (r) {
                if (r.error) return r;
                var url = sb.storage.from(BUCKET_COVERS).getPublicUrl(path).data.publicUrl;
                return { data: { path: path, url: url }, error: null };
            });
    }

    function uploadHero(file) {
        var ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
        var path = 'hero_' + Date.now() + '.' + ext;
        return sb.storage.from(BUCKET_SITE)
            .upload(path, file, { contentType: file.type, upsert: true })
            .then(function (r) {
                if (r.error) return r;
                var url = sb.storage.from(BUCKET_SITE).getPublicUrl(path).data.publicUrl;
                return { data: { path: path, url: url }, error: null };
            });
    }

    /* ======================================================================
     *  5. RENDU DE L'ACCUEIL (index.html)
     * ====================================================================== */
    function renderHome() {
        var heroImg = document.querySelector('.hero__image-frame img');
        var heroFrame = document.querySelector('.hero__image-frame');
        var grid = document.getElementById('stories-grid');
        var countEl = document.getElementById('stories-count');
        if (!heroFrame && !grid) return;

        // Hero image depuis site_settings.
        getSiteSettings().then(function (r) {
            if (r.error) return;
            var url = r.data && r.data.hero_image_url;
            if (url && heroImg) {
                heroImg.src = url;
                heroImg.alt = 'Visuel — Silences Interdit';
            } else if (heroFrame) {
                heroFrame.classList.add('hero__image-frame--empty');
            }
        });

        if (grid) {
            getStories().then(function (r) {
                if (r.error) {
                    grid.innerHTML = '<div class="error-state">Impossible de charger la bibliothèque.</div>';
                    return;
                }
                if (!r.data || !r.data.length) {
                    grid.innerHTML = '<div class="empty-state">Aucune histoire pour l\'instant. Revenez bientôt.</div>';
                    if (countEl) countEl.textContent = '';
                    return;
                }
                if (countEl) {
                    countEl.textContent = r.data.length + ' histoire' + (r.data.length > 1 ? 's' : '') + ' publiée' + (r.data.length > 1 ? 's' : '');
                }
                grid.innerHTML = r.data.map(function (s) {
                    var href = 'story.html?id=' + encodeURIComponent(s.id);
                    var badge = s.is_premium
                        ? '<span class="card__badge card__badge--premium">Premium</span>'
                        : '<span class="card__badge card__badge--free">Gratuit</span>';
                    var cover = s.cover_url
                        ? '<img src="' + escapeHtml(s.cover_url) + '" alt="' + escapeHtml(s.title) + '" loading="lazy">'
                        : '<div class="cover-placeholder">✦</div>';
                    return '' +
                        '<a class="card reveal" href="' + href + '">' +
                          '<div class="card__cover">' + cover + '</div>' +
                          badge +
                          '<div class="card__body">' +
                            '<h3 class="card__title">' + escapeHtml(s.title) + '</h3>' +
                            '<p class="card__summary">' + escapeHtml(s.summary || '') + '</p>' +
                            '<span class="card__cta">Lire →</span>' +
                          '</div>' +
                        '</a>';
                }).join('');
                initFadeIn();
            });
        }
    }

    /* ======================================================================
     *  6. RENDU D'UNE HISTOIRE (story.html) + logique premium / paiement
     * ====================================================================== */
    function renderStory() {
        var headEl = document.getElementById('story-head');
        var bodyEl = document.getElementById('story-body');
        if (!headEl || !bodyEl) return;

        var id = getQueryParam('id');
        if (!id) { showStoryError('Histoire introuvable.'); return; }

        // ?tx=XXX dans l'URL (retour Chariow) → mémorisation locale.
        var txInUrl = getQueryParam('tx');
        if (txInUrl) addLocalTransactionId(txInUrl);

        Promise.all([getStory(id), getSiteSettings()]).then(function (results) {
            var r = results[0];
            var settings = (results[1].data) || {};
            if (r.error || !r.data) {
                showStoryError('Cette histoire n\'existe pas ou a été retirée.');
                return;
            }
            var story = r.data;
            renderStoryHead(story);

            if (!story.is_premium) {
                bodyEl.innerHTML = '<div class="story-body__content">' + storyToHtml(story.content) + '</div>';
                initFadeIn();
                return;
            }

            // Histoire premium : vérifier le paiement en base.
            getPaymentsForStory(story.id).then(function (pr) {
                var paid = pr.data && pr.data.length > 0;
                if (paid) {
                    bodyEl.innerHTML = '<div class="story-body__content">' + storyToHtml(story.content) + '</div>';
                } else {
                    renderPremiumLock(story, settings);
                }
                initFadeIn();
            });
        }).catch(function () {
            showStoryError('Une erreur est survenue lors du chargement.');
        });
    }

    function renderStoryHead(story) {
        var headEl = document.getElementById('story-head');
        var badgeClass = story.is_premium ? 'story-head__badge--premium' : 'story-head__badge--free';
        var badgeText = story.is_premium ? 'Premium' : 'Gratuit';
        var coverHtml = story.cover_url
            ? '<img src="' + escapeHtml(story.cover_url) + '" alt="' + escapeHtml(story.title) + '">'
            : '<div class="story-cover__frame--empty"></div>';
        headEl.innerHTML =
            '<span class="story-head__badge ' + badgeClass + '">' + badgeText + '</span>' +
            '<h1 class="story-head__title">' + escapeHtml(story.title) + '</h1>' +
            '<span class="story-head__rule"></span>' +
            '<p class="story-head__summary">' + escapeHtml(story.summary || '') + '</p>' +
            '<div class="story-cover"><div class="story-cover__frame">' + coverHtml + '</div></div>';
    }

    function renderPremiumLock(story, settings) {
        var bodyEl = document.getElementById('story-body');
        var excerpt = (story.content || '').substring(0, 300);
        if (story.content && story.content.length > 300) excerpt += '…';
        var link = story.chariow_link || settings.default_chariow_link || '#';
        bodyEl.innerHTML =
            '<div class="premium-lock">' +
              '<div class="premium-lock__excerpt">' + storyToHtml(excerpt) + '</div>' +
              '<div class="premium-lock__message">' +
                '<p class="premium-lock__title">Histoire premium</p>' +
                '<p class="premium-lock__text">Cette histoire est disponible dans son intégralité après déverrouillage. Paiement sécurisé via Chariow.</p>' +
                '<a class="btn-unlock" href="' + escapeHtml(link) + '" target="_blank" rel="noopener"><span>Débloquer</span></a>' +
              '</div>' +
            '</div>';
    }

    function showStoryError(message) {
        var headEl = document.getElementById('story-head');
        var bodyEl = document.getElementById('story-body');
        if (headEl) headEl.innerHTML = '';
        if (bodyEl) {
            bodyEl.innerHTML =
                '<div class="state-box">' +
                  '<div class="state-box__icon">✦</div>' +
                  '<h2 class="state-box__title">Introuvable</h2>' +
                  '<p class="state-box__text">' + escapeHtml(message) + '</p>' +
                  '<a class="btn-back" href="index.html">Retour à la bibliothèque</a>' +
                '</div>';
        }
    }

    /* ======================================================================
     *  7. ANIMATIONS (fade-in scroll + parallaxe hero)
     * ====================================================================== */
    function initFadeIn() {
        var targets = document.querySelectorAll('.reveal:not(.is-visible)');
        if (!targets.length) return;
        if (!('IntersectionObserver' in window)) {
            targets.forEach(function (el) { el.classList.add('is-visible'); });
            return;
        }
        var observer = new IntersectionObserver(function (entries) {
            entries.forEach(function (entry) {
                if (entry.isIntersecting) {
                    entry.target.classList.add('is-visible');
                    observer.unobserve(entry.target);
                }
            });
        }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
        targets.forEach(function (el) { observer.observe(el); });
    }

    function initParallax() {
        var hero = document.querySelector('.hero');
        var frame = document.querySelector('.hero__image-frame');
        if (!hero || !frame) return;
        var mobile = window.matchMedia('(max-width: 767px)');
        var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (mobile.matches || reduced.matches) return;
        var ticking = false;
        function update() {
            var rect = hero.getBoundingClientRect();
            if (rect.bottom > 0 && rect.top < window.innerHeight) {
                var scrolled = window.scrollY || window.pageYOffset;
                var offset = Math.min(Math.max(scrolled * 0.18, 0), 50);
                frame.style.transform = 'translateY(' + offset + 'px)';
            }
            ticking = false;
        }
        window.addEventListener('scroll', function () {
            if (!ticking) { window.requestAnimationFrame(update); ticking = true; }
        }, { passive: true });
    }

    /* ======================================================================
     *  8. MODALE DE CONFIRMATION DE SUPPRESSION
     * ====================================================================== */
    function initDeleteModal() {
        document.addEventListener('click', function (ev) {
            var btn = ev.target.closest('.btn-supprimer');
            if (!btn) return;
            ev.preventDefault();
            var storyId = btn.getAttribute('data-id');
            openDeleteModal(storyId);
        });
    }

    function openDeleteModal(storyId) {
        var existing = document.getElementById('si-modal-backdrop');
        if (existing) existing.remove();

        var backdrop = document.createElement('div');
        backdrop.id = 'si-modal-backdrop';
        backdrop.className = 'si-modal-backdrop';
        backdrop.setAttribute('role', 'dialog');
        backdrop.setAttribute('aria-modal', 'true');
        backdrop.innerHTML =
            '<div class="si-modal">' +
              '<div class="si-modal__icon" aria-hidden="true">✦</div>' +
              '<h3 class="si-modal__title">Supprimer cette histoire ?</h3>' +
              '<p class="si-modal__message">Cette action est irréversible. L\'histoire et son image de couverture seront définitivement supprimées.</p>' +
              '<div class="si-modal__actions">' +
                '<button type="button" class="si-modal__btn si-modal__btn--cancel">Annuler</button>' +
                '<button type="button" class="si-modal__btn si-modal__btn--confirm">Supprimer</button>' +
              '</div>' +
            '</div>';
        document.body.appendChild(backdrop);

        var cancelBtn = backdrop.querySelector('.si-modal__btn--cancel');
        var confirmBtn = backdrop.querySelector('.si-modal__btn--confirm');

        function close() {
            backdrop.classList.remove('is-open');
            document.removeEventListener('keydown', onKey);
            setTimeout(function () { backdrop.remove(); }, 250);
        }
        function onKey(ev) { if (ev.key === 'Escape') close(); }
        function onConfirm() {
            close();
            if (storyId) {
                deleteStory(storyId).then(function () { refreshStoriesTable(); }).catch(function () { refreshStoriesTable(); });
            }
        }

        document.addEventListener('keydown', onKey);
        backdrop.addEventListener('click', function (ev) { if (ev.target === backdrop) close(); });
        cancelBtn.addEventListener('click', close);
        confirmBtn.addEventListener('click', onConfirm);

        requestAnimationFrame(function () { backdrop.classList.add('is-open'); });
        setTimeout(function () { cancelBtn.focus(); }, 50);
    }

    /* ======================================================================
     *  9. APERÇU D'IMAGE AVANT UPLOAD (FileReader)
     * ====================================================================== */
    function initImagePreview() {
        var inputs = document.querySelectorAll('input[type="file"][data-preview]');
        if (!inputs.length || !('FileReader' in window)) return;
        inputs.forEach(function (input) {
            var targetSel = input.getAttribute('data-preview');
            var box = targetSel ? document.querySelector(targetSel) : null;
            if (!box) {
                box = document.createElement('div');
                box.className = 'upload-preview';
                box.style.display = 'none';
                input.parentNode.appendChild(box);
            }
            input.addEventListener('change', function () {
                box.innerHTML = '';
                box.style.display = 'none';
                var file = input.files && input.files[0];
                if (!file) return;
                var reader = new FileReader();
                reader.onload = function (e) {
                    box.innerHTML =
                        '<img class="upload-preview__img" src="' + e.target.result + '" alt="Aperçu">' +
                        '<div class="upload-preview__meta"><strong>' + escapeHtml(file.name) + '</strong><br>' +
                        formatFileSize(file.size) + '</div>';
                    box.style.display = 'flex';
                };
                reader.readAsDataURL(file);
            });
        });
    }

    /* ======================================================================
     *  10. VALIDATION CÔTÉ CLIENT DES FORMULAIRES
     * ====================================================================== */
    function initFormValidation() {
        var loginForm = document.getElementById('login-form');
        if (loginForm) {
            loginForm.addEventListener('submit', function (ev) {
                ev.preventDefault();
                clearErrors(loginForm);
                var email = document.getElementById('email');
                var pass = document.getElementById('password');
                var ok = true;
                if (!email || !isValidEmail(email.value.trim())) { showError(email, 'Adresse email invalide.'); ok = false; }
                if (!pass || pass.value === '') { showError(pass, 'Veuillez saisir votre mot de passe.'); ok = false; }
                if (!ok) return;
                var alertBox = document.getElementById('login-alert');
                if (alertBox) alertBox.style.display = 'none';
                login(email.value.trim(), pass.value).then(function (r) {
                    if (r.error) {
                        if (alertBox) { alertBox.textContent = 'Identifiants incorrects.'; alertBox.style.display = 'flex'; }
                        return;
                    }
                    window.location.href = 'admin.html';
                }).catch(function () {
                    if (alertBox) { alertBox.textContent = 'Identifiants incorrects.'; alertBox.style.display = 'flex'; }
                });
            });
        }

        var storyForm = document.getElementById('story-form');
        if (storyForm) {
            storyForm.addEventListener('submit', function (ev) {
                ev.preventDefault();
                clearErrors(storyForm);
                var ok = true;
                var title = document.getElementById('title');
                var content = document.getElementById('content');
                var cover = document.getElementById('cover');
                if (!title || title.value.trim() === '') { showError(title, 'Le titre est obligatoire.'); ok = false; }
                if (!content || content.value.trim() === '') { showError(content, 'Le texte de l\'histoire est obligatoire.'); ok = false; }
                if (cover && cover.files[0] && !validateImageFile(cover.files[0])) { showError(cover, 'Image invalide (JPG/PNG/WebP, max 5 Mo).'); ok = false; }
                if (!ok) return;
                submitStoryForm(storyForm);
            });
        }

        var settingsForm = document.getElementById('settings-form');
        if (settingsForm) {
            settingsForm.addEventListener('submit', function (ev) {
                ev.preventDefault();
                clearErrors(settingsForm);
                var hero = document.getElementById('hero');
                if (hero && hero.files[0] && !validateImageFile(hero.files[0])) {
                    showError(hero, 'Image invalide (JPG/PNG/WebP, max 5 Mo).');
                    return;
                }
                submitSettingsForm(settingsForm);
            });
        }
    }

    function validateImageFile(file) {
        var allowed = ['image/jpeg', 'image/png', 'image/webp'];
        if (allowed.indexOf(file.type) === -1) return false;
        if (file.size > 5 * 1024 * 1024) return false;
        return true;
    }

    function showError(field, message) {
        if (!field) return;
        var container = field.closest('.form-row, .field') || field.parentNode;
        var existing = container.querySelector('.field-error');
        if (existing) existing.remove();
        var err = document.createElement('div');
        err.className = 'field-error';
        err.textContent = '✦ ' + message;
        container.appendChild(err);
    }

    function clearErrors(form) {
        if (!form) return;
        form.querySelectorAll('.field-error').forEach(function (el) { el.remove(); });
    }

    /* ======================================================================
     *  11. COMPTEUR DE CARACTÈRES
     * ====================================================================== */
    function initCharCounters() {
        var fields = document.querySelectorAll('[data-counter]');
        fields.forEach(function (field) {
            var max = parseInt(field.getAttribute('data-counter'), 10) || 1000;
            var container = field.closest('.form-row, .field') || field.parentNode;
            if (container.querySelector('.char-counter')) return;
            var counter = document.createElement('div');
            counter.className = 'char-counter';
            container.appendChild(counter);
            function refresh() {
                var len = field.value.length;
                counter.textContent = len + ' / ' + max + ' caractères';
                counter.classList.toggle('is-over', len > max);
            }
            field.addEventListener('input', refresh);
            refresh();
        });
    }

    /* ======================================================================
     *  12. MENU MOBILE + ONGLETS ADMIN
     * ====================================================================== */
    function initMobileMenu() {
        var header = document.querySelector('.site-header');
        var nav = header ? header.querySelector('.site-header__nav') : null;
        if (!header || !nav) return;
        var burger = document.createElement('button');
        burger.type = 'button';
        burger.className = 'menu-burger';
        burger.setAttribute('aria-label', 'Ouvrir le menu');
        burger.innerHTML = '<span></span><span></span><span></span>';
        header.insertBefore(burger, nav);
        function toggle() { header.classList.toggle('menu-ouvert'); }
        burger.addEventListener('click', toggle);
        nav.querySelectorAll('a').forEach(function (l) {
            l.addEventListener('click', function () { header.classList.remove('menu-ouvert'); });
        });
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape') header.classList.remove('menu-ouvert');
        });
        window.matchMedia('(min-width: 768px)').addEventListener('change', function (e) {
            if (e.matches) header.classList.remove('menu-ouvert');
        });
    }

    function initTabs() {
        var buttons = document.querySelectorAll('.tab-btn');
        var panels = document.querySelectorAll('.tab-panel');
        if (!buttons.length || !panels.length) return;
        buttons.forEach(function (btn) {
            btn.addEventListener('click', function () {
                var target = btn.getAttribute('data-tab');
                if (!target) return;
                switchTab(target);
                if (target === 'stories') refreshStoriesTable();
                if (target === 'edit') prepareEditForm();
            });
        });
    }

    function switchTab(name) {
        var buttons = document.querySelectorAll('.tab-btn');
        var panels = document.querySelectorAll('.tab-panel');
        buttons.forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-tab') === name); });
        panels.forEach(function (p) { p.classList.toggle('is-active', p.id === 'panel-' + name); });
    }

    /* ======================================================================
     *  13. SPÉCIFIQUE ADMIN (rendu tableau, formulaires, logout)
     * ====================================================================== */

    function refreshStoriesTable() {
        var tbody = document.getElementById('stories-tbody');
        if (!tbody) return;
        tbody.innerHTML = '<tr><td colspan="5" class="cell-loading">Chargement…</td></tr>';
        getStories().then(function (r) {
            if (r.error || !r.data) {
                tbody.innerHTML = '<tr><td colspan="5" class="cell-loading">Erreur de chargement.</td></tr>';
                return;
            }
            if (!r.data.length) {
                tbody.innerHTML = '<tr><td colspan="5" class="cell-loading">Aucune histoire. Cliquez sur « Ajouter ».</td></tr>';
                return;
            }
            tbody.innerHTML = r.data.map(function (s) {
                var cover = s.cover_url
                    ? '<img src="' + escapeHtml(s.cover_url) + '" alt="">'
                    : '<div class="cover-placeholder">✦</div>';
                var badge = s.is_premium
                    ? '<span class="badge badge--premium">Premium</span>'
                    : '<span class="badge badge--free">Gratuit</span>';
                return '' +
                    '<tr>' +
                      '<td class="cell-cover">' + cover + '</td>' +
                      '<td class="cell-title">' + escapeHtml(s.title) + '</td>' +
                      '<td>' + badge + '</td>' +
                      '<td class="cell-date">' + escapeHtml(formatDate(s.created_at)) + '</td>' +
                      '<td class="cell-actions">' +
                        '<button class="btn btn--ghost btn--small btn-modifier" data-id="' + escapeHtml(s.id) + '">Modifier</button> ' +
                        '<button class="btn btn--danger btn--small btn-supprimer" data-id="' + escapeHtml(s.id) + '">Supprimer</button>' +
                      '</td>' +
                    '</tr>';
            }).join('');
            tbody.querySelectorAll('.btn-modifier').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    loadStoryIntoForm(btn.getAttribute('data-id'));
                    switchTab('edit');
                });
            });
        });
    }

    function prepareEditForm() {
        var form = document.getElementById('story-form');
        if (!form) return;
        if (!form.getAttribute('data-edit-id')) resetStoryForm();
    }

    function resetStoryForm() {
        var form = document.getElementById('story-form');
        if (!form) return;
        form.reset();
        form.removeAttribute('data-edit-id');
        var ft = document.getElementById('form-title');
        if (ft) ft.textContent = 'Ajouter une histoire';
        var preview = document.querySelector('.upload-preview');
        if (preview) { preview.innerHTML = ''; preview.style.display = 'none'; }
    }

    function loadStoryIntoForm(id) {
        getStory(id).then(function (r) {
            if (r.error || !r.data) return;
            var s = r.data;
            var form = document.getElementById('story-form');
            form.setAttribute('data-edit-id', s.id);
            var ft = document.getElementById('form-title');
            if (ft) ft.textContent = 'Modifier l\'histoire';
            document.getElementById('title').value = s.title || '';
            document.getElementById('summary').value = s.summary || '';
            document.getElementById('content').value = s.content || '';
            var premiumRadio = document.querySelector('input[name="is_premium"][value="' + (s.is_premium ? '1' : '0') + '"]');
            if (premiumRadio) premiumRadio.checked = true;
            document.getElementById('chariow_link').value = s.chariow_link || '';
            form.querySelectorAll('[data-counter]').forEach(function (f) { f.dispatchEvent(new Event('input')); });
            var preview = document.querySelector('.upload-preview');
            if (preview && s.cover_url) {
                preview.innerHTML = '<img class="upload-preview__img" src="' + escapeHtml(s.cover_url) + '" alt="Aperçu"><div class="upload-preview__meta"><strong>Couverture actuelle</strong></div>';
                preview.style.display = 'flex';
            }
        });
    }

    function submitStoryForm(form) {
        var flash = document.getElementById('story-flash');
        function showFlash(type, msg) {
            if (!flash) return;
            flash.className = 'flash flash--' + type;
            flash.textContent = msg;
            flash.style.display = 'flex';
        }
        var editId = form.getAttribute('data-edit-id');
        var cover = document.getElementById('cover');
        var coverFile = cover && cover.files[0];

        function persist(coverUrl) {
            var data = {
                title: document.getElementById('title').value.trim(),
                summary: document.getElementById('summary').value.trim(),
                content: document.getElementById('content').value,
                is_premium: document.querySelector('input[name="is_premium"]:checked').value === '1',
                chariow_link: document.getElementById('chariow_link').value.trim() || null
            };
            if (coverUrl) data.cover_url = coverUrl;
            if (editId) {
                updateStory(editId, data).then(function (r) {
                    if (r.error) { showFlash('error', 'Erreur : ' + supabaseError(r.error)); return; }
                    showFlash('success', 'Histoire mise à jour.');
                    resetStoryForm();
                    switchTab('stories');
                });
            } else {
                addStory(data).then(function (r) {
                    if (r.error) { showFlash('error', 'Erreur : ' + supabaseError(r.error)); return; }
                    showFlash('success', 'Histoire ajoutée.');
                    resetStoryForm();
                    switchTab('stories');
                });
            }
        }

        if (coverFile) {
            var tempId = editId || ('tmp_' + Date.now());
            uploadCover(coverFile, tempId).then(function (r) {
                if (r.error) { showFlash('error', 'Upload couverture impossible.'); return; }
                persist(r.data.url);
            });
        } else {
            persist(null);
        }
    }

    function submitSettingsForm(form) {
        var flash = document.getElementById('settings-flash');
        function showFlash(type, msg) {
            if (!flash) return;
            flash.className = 'flash flash--' + type;
            flash.textContent = msg;
            flash.style.display = 'flex';
        }
        var hero = document.getElementById('hero');
        var heroFile = hero && hero.files[0];
        var defaultLink = document.getElementById('default_chariow_link');
        var patch = {};
        if (defaultLink) patch.default_chariow_link = defaultLink.value.trim() || null;

        if (heroFile) {
            uploadHero(heroFile).then(function (r) {
                if (r.error) { showFlash('error', 'Upload hero impossible.'); return; }
                patch.hero_image_url = r.data.url;
                updateSettings(patch).then(function (rr) {
                    if (rr.error) { showFlash('error', 'Erreur : ' + supabaseError(rr.error)); return; }
                    showFlash('success', 'Paramètres enregistrés.');
                });
            });
        } else if (Object.keys(patch).length) {
            updateSettings(patch).then(function (rr) {
                if (rr.error) { showFlash('error', 'Erreur : ' + supabaseError(rr.error)); return; }
                showFlash('success', 'Paramètres enregistrés.');
            });
        } else {
            showFlash('error', 'Rien à enregistrer.');
        }
    }

    function loadSettingsIntoForm() {
        var form = document.getElementById('settings-form');
        if (!form) return;
        getSiteSettings().then(function (r) {
            if (r.error || !r.data) return;
            var link = document.getElementById('default_chariow_link');
            if (link) link.value = r.data.default_chariow_link || '';
        });
    }

    function initLogoutButton() {
        var btn = document.getElementById('btn-logout');
        if (!btn) return;
        btn.addEventListener('click', function (ev) {
            ev.preventDefault();
            logout().then(function () { window.location.href = 'index.html'; });
        });
    }

    function initAdmin() {
        var isAdminPage = document.body.getAttribute('data-page') === 'admin';
        if (!isAdminPage) return;
        requireAuth().then(function (ok) {
            if (!ok) return;
            refreshStoriesTable();
            loadSettingsIntoForm();
            var cancelBtn = document.getElementById('btn-cancel-edit');
            if (cancelBtn) cancelBtn.addEventListener('click', function () { resetStoryForm(); switchTab('stories'); });
        });
    }

    function initLoginPage() {
        var isLoginPage = document.body.getAttribute('data-page') === 'login';
        if (!isLoginPage) return;
        isLoggedIn().then(function (ok) { if (ok) window.location.href = 'admin.html'; });
    }

    /* ======================================================================
     *  INITIALISATION GLOBALE
     * ====================================================================== */
    function boot() {
        initFadeIn();
        initParallax();
        initMobileMenu();
        initTabs();
        initDeleteModal();
        initImagePreview();
        initFormValidation();
        initCharCounters();
        initLogoutButton();
        renderHome();
        renderStory();
        initLoginPage();
        initAdmin();
    }

    initSupabase().then(function () {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', boot);
        } else {
            boot();
        }
    });

    // Exposer pour débogage console (aucun secret).
    window.SI = {
        getStories: getStories, getStory: getStory, getSiteSettings: getSiteSettings,
        refreshStoriesTable: refreshStoriesTable, switchTab: switchTab
    };
})();
