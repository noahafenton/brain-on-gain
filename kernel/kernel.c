/* The per-step loop of site/circuit.js's run(), compiled to WebAssembly for speed (see kernel/build.sh).

   It does exactly what the JavaScript does, in the same order, so the two give the same answers: tests/test_kernel.py
   holds them together. The math functions come from JavaScript's own Math (imported), so even those match. Setting up
   the circuit (pieces, reduce), the rare hard step that needs the full fallback, and everything else stay in
   JavaScript, which reads and writes the same arrays in this module's memory. */

typedef unsigned int u32;
#ifndef NATIVE // (an address: 32 bits in WebAssembly. Defined otherwise only to time this code outside a browser.)
typedef u32 addr;
#endif
typedef unsigned char u8;

/* Math, here rather than imported from JavaScript: a call out of WebAssembly for every exp() costs more than the rest
   of the step. These are musl's (from FreeBSD's msun, from Sun's fdlibm), accurate to about one unit in the last place:
   the answers match JavaScript's to rounding, not bit for bit. tests/test_kernel.py checks both. */
typedef unsigned long long u64;
typedef union { double f; u64 i; } bits;
static double scalbn_(double x, int n) { // x * 2^n
  bits u; double y = x;
  if (n > 1023) { y *= 0x1p1023; n -= 1023; if (n > 1023) { y *= 0x1p1023; n -= 1023; if (n > 1023) n = 1023; } }
  else if (n < -1022) { y *= 0x1p-1022 * 0x1p53; n += 1022 - 53; if (n < -1022) { y *= 0x1p-1022 * 0x1p53; n += 1022 - 53; if (n < -1022) n = -1022; } }
  u.i = (u64)(0x3ff + n) << 52; return y * u.f;
}
static double js_exp(double x) {
  static const double half[2] = {0.5, -0.5}, ln2hi = 6.93147180369123816490e-01, ln2lo = 1.90821492927058770002e-10,
    invln2 = 1.44269504088896338700e+00, P1 = 1.66666666666666019037e-01, P2 = -2.77777777770155933842e-03,
    P3 = 6.61375632143793436117e-05, P4 = -1.65339022054652515390e-06, P5 = 4.13813679705723846039e-08;
  bits u = {x}; double hi, lo, c, xx, y; int k, sign = u.i >> 63; unsigned hx = (u.i >> 32) & 0x7fffffff;
  if (hx >= 0x4086232b) { // |x| >= 708.39 or nan
    if (x != x) return x;
    if (x > 709.782712893383973096) return x * 0x1p1023;
    if (x < -708.39641853226410622 && x < -745.13321910194110842) return 0;
  }
  if (hx > 0x3fd62e42) { // |x| > 0.5 ln2
    if (hx >= 0x3ff0a2b2) k = (int)(invln2 * x + half[sign]); // |x| >= 1.5 ln2
    else k = 1 - sign - sign;
    hi = x - k * ln2hi; lo = k * ln2lo; x = hi - lo;
  } else if (hx > 0x3e300000) { k = 0; hi = x; lo = 0; } // |x| > 2^-28
  else return 1 + x;
  xx = x * x;
  c = x - xx * (P1 + xx * (P2 + xx * (P3 + xx * (P4 + xx * P5))));
  y = 1 + (x * c / (2 - c) - lo + hi);
  return k == 0 ? y : scalbn_(y, k);
}
static const double ln2_hi = 6.93147180369123816490e-01, ln2_lo = 1.90821492927058770002e-10,
  Lg1 = 6.666666666666735130e-01, Lg2 = 3.999999999940941908e-01, Lg3 = 2.857142874366239149e-01, Lg4 = 2.222219843214978396e-01,
  Lg5 = 1.818357216161805012e-01, Lg6 = 1.531383769920937332e-01, Lg7 = 1.479819860511658591e-01;
static double js_log(double x) {
  bits u = {x}; double hfsq, f, s, z, R, w, t1, t2, dk; unsigned hx = u.i >> 32; int k = 0;
  if (hx < 0x00100000 || hx >> 31) {
    if (u.i << 1 == 0) return -1 / (x * x);
    if (hx >> 31) return (x - x) / 0.0;
    k -= 54; x *= 0x1p54; u.f = x; hx = u.i >> 32;
  } else if (hx >= 0x7ff00000) return x;
  else if (hx == 0x3ff00000 && u.i << 32 == 0) return 0;
  hx += 0x3ff00000 - 0x3fe6a09e; k += (int)(hx >> 20) - 0x3ff; hx = (hx & 0x000fffff) + 0x3fe6a09e;
  u.i = (u64)hx << 32 | (u.i & 0xffffffff); x = u.f;
  f = x - 1.0; hfsq = 0.5 * f * f; s = f / (2.0 + f); z = s * s; w = z * z;
  t1 = w * (Lg2 + w * (Lg4 + w * Lg6)); t2 = z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7))); R = t2 + t1; dk = k;
  return s * (hfsq + R) + dk * ln2_lo - hfsq + f + dk * ln2_hi;
}
static double js_log1p(double x) {
  bits u = {x}; double hfsq, f, c = 0, s, z, R, w, t1, t2, dk; unsigned hx = u.i >> 32, hu; int k = 1;
  if (hx < 0x3fda827a || hx >> 31) { // 1+x < sqrt(2)+
    if (hx >= 0xbff00000) { if (x == -1) return x / 0.0; return (x - x) / 0.0; } // x <= -1
    if (hx << 1 < 0x3ca00000 << 1) return x; // |x| < 2^-53
    if (hx <= 0xbfd2bec4) { k = 0; c = 0; f = x; } // sqrt(2)/2- <= 1+x < sqrt(2)+
  } else if (hx >= 0x7ff00000) return x;
  if (k) {
    u.f = 1 + x; hu = u.i >> 32; hu += 0x3ff00000 - 0x3fe6a09e; k = (int)(hu >> 20) - 0x3ff;
    if (k < 54) { c = k >= 2 ? 1 - (u.f - x) : x - (u.f - 1); c /= u.f; } else c = 0;
    hu = (hu & 0x000fffff) + 0x3fe6a09e; u.i = (u64)hu << 32 | (u.i & 0xffffffff); f = u.f - 1;
  }
  hfsq = 0.5 * f * f; s = f / (2.0 + f); z = s * s; w = z * z;
  t1 = w * (Lg2 + w * (Lg4 + w * Lg6)); t2 = z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7))); R = t2 + t1; dk = k;
  return s * (hfsq + R) + (dk * ln2_lo + c) - hfsq + f + dk * ln2_hi;
}
// x^y for the laws here, where x > 0: through the logarithm, so off by up to a dozen units in the last place.
static double js_pow(double x, double y) { return x > 0 ? js_exp(y * js_log(x)) : (x == 0 ? 0 : (x - x) / 0.0); }
static double js_atan(double x) {
  static const double atanhi[] = {4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00},
    atanlo[] = {2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17},
    aT[] = {3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
            9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
            4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02};
  bits u = {x}; double w, s1, s2, z; unsigned ix = u.i >> 32, sign = ix >> 31; int id;
  ix &= 0x7fffffff;
  if (ix >= 0x44100000) { if (x != x) return x; z = atanhi[3] + 0x1p-120; return sign ? -z : z; }
  if (ix < 0x3fdc0000) { if (ix < 0x3e400000) return x; id = -1; }
  else {
    x = __builtin_fabs(x);
    if (ix < 0x3ff30000) { if (ix < 0x3fe60000) { id = 0; x = (2.0 * x - 1.0) / (2.0 + x); } else { id = 1; x = (x - 1.0) / (x + 1.0); } }
    else { if (ix < 0x40038000) { id = 2; x = (x - 1.5) / (1.0 + 1.5 * x); } else { id = 3; x = -1.0 / x; } }
  }
  z = x * x; w = z * z;
  s1 = z * (aT[0] + w * (aT[2] + w * (aT[4] + w * (aT[6] + w * (aT[8] + w * aT[10])))));
  s2 = w * (aT[1] + w * (aT[3] + w * (aT[5] + w * (aT[7] + w * aT[9]))));
  if (id < 0) return x - x * (s1 + s2);
  z = atanhi[id] - (x * (s1 + s2) - atanlo[id] - x);
  return sign ? -z : z;
}
static double js_tanh(double x) { // the op amp's slew limit only
  double a = __builtin_fabs(x), t;
  if (a < 0x1p-28) return x;
  if (a > 22) t = 1;
  else if (a < 0.55) { // e^2a - 1 without the cancellation (Kahan's trick), then tanh = e / (e + 2)
    double u = js_exp(2 * a), e = u == 1 ? 2 * a : (u - 1) * (2 * a) / js_log(u);
    t = e / (e + 2);
  }
  else t = 1 - 2 / (js_exp(2 * a) + 1);
  return x < 0 ? -t : t;
}
// for the tests: each function, as the laws see it
double math_test(int which, double x, double y) {
  switch (which) { case 0: return js_exp(x); case 1: return js_log(x); case 2: return js_log1p(x); case 3: return js_pow(x, y); case 4: return js_atan(x); default: return js_tanh(x); }
}

#define NaN (__builtin_nan(""))
static inline int isnan_(double x) { return x != x; }
static inline double fabs_(double x) { return __builtin_fabs(x); }
static inline double sqrt_(double x) { return __builtin_sqrt(x); }
// Math.max and Math.min: NaN if either is
static inline double jmax(double a, double b) { return isnan_(a) || isnan_(b) ? NaN : (a > b ? a : b); }
static inline double jmin(double a, double b) { return isnan_(a) || isnan_(b) ? NaN : (a < b ? a : b); }

// ---- memory: a bump allocator, emptied before each run ----
#ifndef NATIVE
extern unsigned char __heap_base;
static addr top = 0;
addr reset(void) { top = ((addr)&__heap_base + 15) & ~(addr)15; return top; }
addr grab(u32 bytes) { if (!top) reset(); addr p = top; top += (bytes + 15) & ~15u; return p; }
addr used(void) { return top; }
#endif

// Two numbers at a time (WebAssembly SIMD)
typedef double v2 __attribute__((vector_size(16)));
#define PAIR(x) ((v2){(x), (x)})
#define EVEN(n) (((n) + 1) & ~1)

// ---- the circuit, as run() hands it over ----
static int K, R, nc, ns, P, rows, m, off, mem0, nRails;
static double *F, *base, *v, *was, *cur, *slope, *L, *B, *hist, *vin, *sines, *outs, *self;
static double *J, *d, *fixed, *gain;
static int *start, *owner, *act, *col, *rails;
static u8 *on;
static double *lawp;   // each part's law: [type, params...], LAW_SIZE numbers apiece
static double *limp;   // each controlling voltage's step limit: [type, a, b], 3 numbers apiece
static int N;          // steps in this run
/* F again, laid out for speed: `mem` multiplies what each step starts from (the fixed sources, the input, the sine sources,
   and what the capacitors and coils remember, all in `from`), and `push` the nonlinear currents. Rows go in bands of eight,
   each band column by column, so eight sums build up side by side. */
static double *mem, *push, *from, *sums;
static int nm;         // columns in mem
// The active parts' own corner of F (a row per controlling voltage, a column per part), kept until a part joins or leaves
static double *W;
static int *parts, *at, q, n, wide, stale; // at: which active part each active row belongs to
static double iterations, railed;
#define LAW_SIZE 8

void setup(int K_, int R_, int nc_, int ns_, int P_, int N_, addr pF, addr pbase, addr pv, addr pwas, addr pcur, addr pslope, addr pL, addr pB,
           addr phist, addr pvin, addr psines, addr pouts, addr pself, addr pJ, addr pd, addr pfixed, addr pgain, addr pstart, addr powner,
           addr pact, addr pcol, addr pon, addr plaw, addr plim, addr prails, int nRails_) {
  K = K_; R = R_; nc = nc_; ns = ns_; P = P_; N = N_; rows = R + nc + P; m = 2 + ns + nc + K; off = m - K; mem0 = 2 + ns;
  F = (double *)pF; base = (double *)pbase; v = (double *)pv; was = (double *)pwas; cur = (double *)pcur; slope = (double *)pslope;
  L = (double *)pL; B = (double *)pB; hist = (double *)phist; vin = (double *)pvin; sines = (double *)psines; outs = (double *)pouts;
  self = (double *)pself; J = (double *)pJ; d = (double *)pd; fixed = (double *)pfixed; gain = (double *)pgain;
  start = (int *)pstart; owner = (int *)powner; act = (int *)pact; col = (int *)pcol; on = (u8 *)pon;
  lawp = (double *)plaw; limp = (double *)plim; rails = (int *)prails; nRails = nRails_;
  iterations = 0; railed = 0; stale = 1;
  nm = m - K;
  int bands = (rows + 7) / 8;
  mem = (double *)grab(bands * 64 * nm); push = (double *)grab(bands * 64 * K); from = (double *)grab(8 * nm); sums = (double *)grab(bands * 64);
  W = (double *)grab(8 * R * EVEN(K)); parts = (int *)grab(4 * K); at = (int *)grab(4 * R);
  for (int b = 0; b < bands; b++) for (int i = 0; i < 8; i++) {
    int j = 8 * b + i;
    for (int c = 0; c < nm; c++) mem[b * 8 * nm + 8 * c + i] = j < rows ? F[j * m + c] : 0;
    for (int k = 0; k < K; k++) push[b * 8 * K + 8 * k + i] = j < rows ? F[j * m + nm + k] : 0;
  }
}
double counted_iterations(void) { return iterations; }
double counted_railed(void) { return railed; }

// out = M x, for a matrix laid out in bands of eight rows, from the band holding row `first`
static void times(const double *M, const double *x, int cols, double *out, int first) {
  for (int b = first / 8; b < (rows + 7) / 8; b++) {
    const v2 *p = (const v2 *)(M + b * 8 * cols);
    v2 s0 = PAIR(0), s1 = PAIR(0), s2 = PAIR(0), s3 = PAIR(0), *o = (v2 *)(out + 8 * b);
    for (int c = 0; c < cols; c++, p += 4) { v2 y = PAIR(x[c]); s0 += p[0] * y; s1 += p[1] * y; s2 += p[2] * y; s3 += p[3] * y; }
    o[0] = s0; o[1] = s1; o[2] = s2; o[3] = s3;
  }
}
// a . b, for rows padded to an even length
static inline double dot(const double *a, const double *b, int len) {
  v2 s = PAIR(0);
  for (int c = 0; c < len; c += 2) s += *(const v2 *)(a + c) * *(const v2 *)(b + c);
  return s[0] + s[1];
}
static inline void less(double *a, const double *b, double f, int c, int len) { // a -= f b, from the pair holding column c
  v2 y = PAIR(f);
  for (c &= ~1; c < len; c += 2) *(v2 *)(a + c) -= y * *(const v2 *)(b + c);
}

// ---- the laws (as site/circuit.js) ----
#define VT_GMIN 1e-12
// softplus(z) = ln(1 + e^z), and its slope, which share an exponential
static inline double softplus2(double z, double *slope_) {
  double e = js_exp(-fabs_(z));
  *slope_ = z >= 0 ? 1 / (1 + e) : e / (1 + e);
  return jmax(z, 0) + js_log1p(e);
}

static void eval(int k) {
  const double *p = lawp + k * LAW_SIZE;
  int at = start[k], type = (int)p[0];
  if (type == 1) { // a diode junction
    double x = v[at], is = p[1], a = p[2], e = js_exp(jmin(x * a, 80));
    cur[k] = is * (e - 1) + VT_GMIN * x; slope[at] = is * a * e + VT_GMIN;
  } else if (type == 2) { // a triode's plate current
    double mu = p[1], ex = p[2], kg1 = p[3], kp = p[4], kvb = p[5];
    double vg = v[at], vp = v[at + 1], q = sqrt_(kvb + vp * vp), z = kp * (1 / mu + vg / q);
    double sig, sp = softplus2(z, &sig), e1 = (vp / kp) * sp;
    if (!(e1 > 0)) { cur[k] = 0; slope[at] = 0; slope[at + 1] = 0; return; }
    double pw = js_pow(e1, ex), di = (2 * ex * pw) / (e1 * kg1);
    cur[k] = (2 * pw) / kg1;
    slope[at] = di * ((vp * sig) / q);
    slope[at + 1] = di * (sp / kp - (sig * vg * vp * vp) / (q * q * q));
  } else if (type == 3) { // a pentode's plate current
    double mu = p[1], ex = p[2], kg1 = p[3], kp = p[4], kvb = p[5];
    double g1 = v[at], g2 = jmax(v[at + 1], 1e-9), vp = v[at + 2], z = kp * (1 / mu + g1 / g2);
    double sig, sp = softplus2(z, &sig), e1 = (g2 / kp) * sp;
    if (!(e1 > 0) || !(v[at + 1] > 0)) { cur[k] = 0; slope[at] = 0; slope[at + 1] = 0; slope[at + 2] = 0; return; }
    double pw = js_pow(e1, ex), a = js_atan(vp / kvb), di = (2 * ex * pw) / (e1 * kg1);
    cur[k] = ((2 * pw) / kg1) * a;
    slope[at] = di * sig * a;
    slope[at + 1] = di * (sp / kp - (sig * g1) / g2) * a;
    slope[at + 2] = ((2 * pw) / kg1) * (kvb / (kvb * kvb + vp * vp));
  } else if (type == 4) { // its screen current
    double mu = p[1], ex = p[2], kg2 = p[3], u = v[at + 1] / mu + v[at];
    if (!(u > 0)) { cur[k] = 0; slope[at] = 0; slope[at + 1] = 0; return; }
    double pw = js_pow(u, ex), dd = (ex * pw) / (u * kg2);
    cur[k] = pw / kg2; slope[at] = dd; slope[at + 1] = dd / mu;
  } else if (type == 5) { // a vacuum diode (half a rectifier tube)
    double x = v[at], kk = p[1], ex = p[2];
    if (!(x > 0)) { cur[k] = VT_GMIN * x; slope[at] = VT_GMIN; return; }
    double pw = js_pow(x, ex); cur[k] = kk * pw + VT_GMIN * x; slope[at] = (ex * kk * pw) / x + VT_GMIN;
  } else { // 6: an op amp's input stage, leveling off at its speed limit
    double x = v[at], gm = p[1], imax = p[2], t = js_tanh((gm * x) / imax);
    cur[k] = imax * t - gm * x; slope[at] = -gm * t * t;
  }
}

static double limit(int a, double next, double was_) {
  const double *p = limp + a * 3;
  if ((int)p[0] == 1) { // a diode's: past the knee, a log step
    double vt = p[1], knee = p[2];
    if (next > knee && fabs_(next - was_) > 2 * vt) {
      if (was_ > 0) { double arg = 1 + (next - was_) / vt; return arg > 0 ? was_ + vt * js_log(arg) : knee; }
      return vt * js_log(next / vt);
    }
    return next;
  }
  double most = p[1]; // 2: at most this far
  return was_ + jmax(-most, jmin(most, next - was_));
}

static int busy(int k, double tol) {
  for (int a = start[k]; a < start[k + 1]; a++) if (fabs_(slope[a] * self[k]) > tol) return 1;
  return 0;
}

// A junction's slope, if its current answers to one voltage and that's steep enough to hold the voltage nearly still; else 0
static inline double stiff(int k) { int a = start[k]; return start[k + 1] == a + 1 && fabs_(slope[a] * self[k]) > 1 ? slope[a] : 0; }

static void solve_dense(double *Jm, double *dv, int size, int stride) {
  for (int k = 0; k < size; k++) {
    double *kk = Jm + k * stride, big = fabs_(kk[k]); int p = k;
    for (int r = k + 1; r < size; r++) { double a = fabs_(Jm[r * stride + k]); if (a > big) { big = a; p = r; } }
    if (p != k) {
      double *pp = Jm + p * stride;
      for (int c = k; c < size; c++) { double t = kk[c]; kk[c] = pp[c]; pp[c] = t; }
      double t = dv[k]; dv[k] = dv[p]; dv[p] = t;
    }
    double inv = 1 / kk[k], dk = dv[k];
    for (int r = k + 1; r < size; r++) {
      double *rr = Jm + r * stride, f = rr[k] * inv;
      if (f != 0) { less(rr, kk, f, k + 1, stride); dv[r] -= f * dk; }
    }
  }
  for (int k = size - 1; k >= 0; k--) { const double *kk = Jm + k * stride; double s = dv[k]; for (int c = k + 1; c < size; c++) s -= kk[c] * dv[c]; dv[k] = s / kk[k]; }
}

static void gather(void) { // the active parts, their controlling voltages, and how each one's current moves them
  q = n = 0; stale = 0;
  for (int k = 0; k < K; k++) if (on[k]) { for (int a = start[k]; a < start[k + 1]; a++) { at[n] = q; act[n++] = a; } parts[q++] = k; }
  wide = EVEN(q);
  for (int i = 0; i < n; i++) {
    const double *row = F + act[i] * m + off;
    for (int j = 0; j < wide; j++) W[i * wide + j] = j < q ? row[parts[j]] : 0;
  }
}

// step() in site/circuit.js: Newton's method on the active parts only
static int step(void) {
  int settled = 0;
  for (int attempt = 0; attempt < K + 1; attempt++) {
    int converged = 0;
    if (stale) gather();
    for (int i = 0; i < n; i++) {
      const double *row = F + act[i] * m + off;
      double s = base[act[i]];
      if (q < K) for (int k = 0; k < K; k++) if (!on[k]) s += row[k] * cur[k];
      fixed[i] = s;
    }
    for (int it = 0; it < 60 && n; it++) {
      iterations++;
      // Newton's step solves for how far each current moves, not each voltage (step() in site/circuit.js says why)
      gain[q] = 0; // (the padding)
      for (int j = 0; j < q; j++) { eval(parts[j]); gain[j] = cur[parts[j]]; }
      for (int i = 0; i < n; i++) d[i] = v[act[i]] - fixed[i] - dot(W + i * wide, gain, wide);
      for (int j = 0, i = 0; j < q; j++) {
        double *row = J + j * wide, s = 0;
        for (int c = 0; c < wide; c++) row[c] = 0;
        double hard = stiff(parts[j]); // a junction conducting hard: its equation divided through by its slope
        for (int a = start[parts[j]]; a < start[parts[j] + 1]; a++, i++) { double g = hard ? 1 : slope[a]; less(row, W + i * wide, g, 0, wide); s += g * d[i]; }
        row[j] += hard ? 1 / hard : 1; gain[j] = s;
      }
      solve_dense(J, gain, q, wide);
      double worst = 0, moved = 0; int limited = 0;
      for (int i = 0; i < n; i++) {
        int a = act[i]; double hard = stiff(owner[a]), move = hard ? gain[at[i]] / hard : d[i] + dot(W + i * wide, gain, wide), want = v[a] - move, next = limit(a, want, v[a]);
        if (next != want) limited = 1;
        worst = jmax(worst, fabs_(next - v[a])); moved = jmax(moved, fabs_(slope[a] * move)); v[a] = next;
      }
      if (worst < 1e-6 || (worst < 1e-3 && moved < 1e-5 && !limited)) { converged = 1; break; }
    }
    if (!n) converged = 1;
    if (!converged) return 0;
    for (int j = 0; j < q; j++) eval(parts[j]);
    int woke = 0;
    for (int k = 0; k < K; k++) {
      if (on[k]) continue;
      for (int a = start[k]; a < start[k + 1]; a++) {
        const double *row = F + a * m + off;
        double s = base[a];
        for (int j = 0; j < K; j++) s += row[j] * cur[j];
        v[a] = limit(a, s, v[a]);
      }
      eval(k);
      if (busy(k, 1e-6)) { on[k] = 1; woke = stale = 1; }
    }
    if (!woke) { settled = 1; break; }
  }
  if (!settled) return 0;
  for (int k = 0; k < K; k++) if (on[k] && !busy(k, 1e-7)) { on[k] = 0; stale = 1; }
  return 1;
}

void finish(int t);

/* Steps `first` up to `to`, as run()'s loop. Returns the step it stopped at when one wouldn't settle (with the state
   as the JavaScript would have it there, so it can carry on with its fallback), or `to` when all went well. */
int steps(int first, int to) {
  stale = 1; // the JavaScript's fallback may have changed which parts are active
  for (int t = first; t < to; t++) {
    from[0] = 1; from[1] = vin[t];
    for (int s = 0; s < ns; s++) from[2 + s] = sines[t * ns + s];
    for (int c = 0; c < nc; c++) { double l = L[c]; from[mem0 + c] = 2 * l - 0.5 * B[c]; B[c] = l; }
    times(mem, from, nm, sums, 0);
    for (int j = 0; j < rows; j++) base[j] = sums[j];
    if (K) {
      for (int a = 0; a < R; a++) { double now = v[a]; v[a] = 2 * now - was[a]; was[a] = now; }
      if (!step()) return t;
    }
    finish(t);
  }
  return to;
}

// The end of a step: each capacitor's and coil's new value, and each watched point
void finish(int t) {
  times(push, cur, K, sums, R);
  for (int j = R; j < rows; j++) {
    double s = base[j] + sums[j];
    if (j < R + nc) L[j - R] = s; else outs[(j - R - nc) * N + t] = s;
  }
  for (int i = 0; i < nRails; i++) if (cur[rails[i]] > 1e-6) railed++;
}
