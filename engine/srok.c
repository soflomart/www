/*
 * SROK runner: reads model.srkw and tokenizer.srkt (SPEC.txt) and writes text.
 *
 * One file for both worlds. With a C compiler it is a command line program:
 *	cc -std=c11 -O3 -ffp-contract=off -o srok srok.c
 *	./srok model.srkw tokenizer.srkt "What is proof of history?"
 * Built for wasm32 with -DSROK_WASM it is the engine of the web page.
 *
 * The only float functions are + - * / and sqrt, so a desktop and a browser
 * give the same tokens. Vectors are cut into groups of 32; inside a group all
 * sums are whole numbers, between groups four float lanes are added in order.
 *
 * Apache License 2.0
 */
#include <stddef.h>
#include <stdint.h>
#include "unicode.h"

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;

#ifdef SROK_WASM
#include <wasm_simd128.h>
#define EXPORT(n) __attribute__((export_name(#n)))
#define SQRT(x) __builtin_sqrt(x)
void *memcpy(void *d, const void *s, size_t n) { u8 *a = d; const u8 *b = s; while (n--) *a++ = *b++; return d; }
void *memset(void *d, int c, size_t n) { u8 *a = d; while (n--) *a++ = (u8)c; return d; }
extern u8 __heap_base;
static size_t brk_at;
static void *get(size_t n)
{
	if (!brk_at)
		brk_at = ((size_t)&__heap_base + 63) & ~(size_t)63;
	size_t at = brk_at, end = (at + n + 63) & ~(size_t)63;
	size_t have = __builtin_wasm_memory_size(0) * 65536;

	if (end > have && __builtin_wasm_memory_grow(0, (end - have + 65535) / 65536) == (size_t)-1)
		return 0;
	brk_at = end;
	return (void *)at;		/* fresh wasm memory is zero */
}
#else
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define EXPORT(n)
#define SQRT(x) sqrt(x)
static void *get(size_t n) { return calloc(1, n); }
#endif

#define G 32
#define MAX_CTX 2048

struct mat {
	int rows, cols, groups;
	int8_t *w;		/* rows * cols small whole numbers */
	float *step, *off;	/* per group: the step, and step * z / 4 */
};

static struct {
	int dim, ffn, layers, heads, kv, vocab, ctx, hd;
	double eps, theta;
	struct mat emb, m[64][7];
	const float *an[64], *fn[64], *on;
	float *K, *V, *cosv, *sinv;
	int pos, ready;
} M;

static float *X, *H1, *Q, *KQ, *VQ, *O, *A, *B, *S, *LOG;
static int8_t xq[4096];
static float xs[128], xz[128];

/* ---- numbers ---------------------------------------------------------- */

static double exp_(double x)	/* e^x from + and *, good to about 1e-13 */
{
	union { double d; u64 u; } p;
	double r, s = 1;
	int k, i;

	if (x < -700)
		return 0;
	if (x > 700)
		x = 700;
	r = x * 1.4426950408889634;
	k = (int)(r < 0 ? r - 0.5 : r + 0.5);
	r = x - k * 0.693147180369123816490 - k * 1.90821492927058770002e-10;
	for (i = 12; i > 0; i--)
		s = 1 + s * r / i;
	p.u = (u64)(k + 1023) << 52;
	return s * p.d;
}

static double ln_(double x)
{
	union { double d; u64 u; } p = { x };
	int e = (int)(p.u >> 52) - 1023, i;
	double t, t2, s = 0;

	p.u = (p.u & 0xfffffffffffffULL) | 0x3ff0000000000000ULL;
	t = (p.d - 1) / (p.d + 1);
	t2 = t * t;
	for (i = 41; i > 0; i -= 2)
		s = s * t2 + 1.0 / i;
	return 2 * t * s + e * 0.6931471805599453;
}

static void sincos_(double a, double *sn, double *cs)
{
	const double tau = 6.283185307179586;
	double k = (double)(long long)(a / tau), s = 0, c = 0, a2;
	int i;

	a -= k * tau;
	if (a > tau / 2)
		a -= tau;
	a2 = a * a;
	for (i = 14; i >= 0; i--) {
		s = 1 - s * a2 / ((2 * i + 2) * (2 * i + 3));
		c = 1 - c * a2 / ((2 * i + 1) * (2 * i + 2));
	}
	*sn = a * s;
	*cs = c;
}

/* ---- reading the weights ---------------------------------------------- */

static const u8 *rp, *rend;
static u16 *table;		/* 15 bits in, length and symbol out */

static u32 r32(void) { u32 v = rp[0] | rp[1] << 8 | rp[2] << 16 | (u32)rp[3] << 24; rp += 4; return v; }
static u32 r16(void) { u32 v = rp[0] | rp[1] << 8; rp += 2; return v; }
static float rf32(void) { union { u32 u; float f; } p; p.u = r32(); return p.f; }

/* A coded run of n whole numbers; put(ctx, i, value) takes each. */
static int run(u32 n, int32_t *o32, int8_t *o8, int shift)
{
	if (rend - rp < 12)
		return -1;
	int32_t base = (int32_t)r32();
	u32 ns = r16(), one = r16(), i, bytes, nb = 0, at = 0;
	const u8 *len = rp, *p, *e;
	u64 acc = 0;

	if (ns == 0 || ns > 1024 || (size_t)(rend - rp) < ns + 4)
		return -1;
	rp += ns;
	bytes = r32();
	if ((size_t)(rend - rp) < bytes)
		return -1;
	p = rp;
	e = rp += bytes;
	if (one != 0xffff) {
		if (one >= ns)
			return -1;
		for (i = 0; i < n; i++)
			if (o8) o8[i] = (int8_t)(base + (int)one + shift); else o32[i] = base + (int)one;
		return 0;
	}
	for (u32 l = 1; l <= 15; l++)
		for (i = 0; i < ns; i++)
			if (len[i] == l) {
				u32 w = 1u << (15 - l);
				if (at + w > 32768)
					return -1;
				while (w--)
					table[at++] = (u16)(i << 4 | l);
			}
	while (at < 32768)
		table[at++] = 0;
	for (i = 0; i < n; i++) {
		while (nb <= 48) {
			acc = acc << 8 | (p < e ? *p : 0);
			p++;
			nb += 8;
		}
		u32 t = table[(acc >> (nb - 15)) & 32767];
		if (!(t & 15))
			return -1;
		nb -= t & 15;
		int v = base + (int)(t >> 4);
		if (o8) o8[i] = (int8_t)(v + shift); else o32[i] = v;
	}
	return 0;
}

static int32_t *tmpa, *tmpb;

static int rmat(struct mat *m, int rows, int cols)
{
	static double pw[16];
	int g, i, j, n;

	if (rend - rp < 12 || (int)r32() != rows || (int)r32() != cols)
		return -1;
	g = (int)r32();
	if (g < G || g % G || cols % g)
		return -1;
	if (pw[0] == 0)
		for (i = 0; i < 16; i++)
			pw[i] = exp_(i / 16.0 * 0.6931471805599453);
	m->rows = rows;
	m->cols = cols;
	m->groups = cols / G;
	m->w = get((size_t)rows * cols);
	m->step = get(sizeof(float) * (size_t)rows * m->groups);
	m->off = get(sizeof(float) * (size_t)rows * m->groups);
	if (!m->w || !m->step || !m->off)
		return -1;
	n = rows * (cols / g);
	if (run(n, tmpa, 0, 0) || run(n, tmpb, 0, 0) || run((u32)rows * cols, 0, m->w, 0))
		return -1;
	for (i = 0; i < n; i++) {
		int e = tmpa[i], k = e >= 0 ? e / 16 : -((15 - e) / 16);
		union { double d; u64 u; } p;

		p.u = (u64)(k + 1023) << 52;
		float st = (float)(pw[e - 16 * k] * p.d), of = (float)(st * (tmpb[i] * 0.25));
		for (j = 0; j < g / G; j++) {
			m->step[i * (g / G) + j] = st;
			m->off[i * (g / G) + j] = of;
		}
	}
	return 0;
}

static const float *rvec(int n)
{
	float *v = get(sizeof(float) * n);

	for (int i = 0; v && i < n; i++)
		v[i] = rf32();
	return v;
}

/* Returns 0 when the header makes sense; then call srok_layer until it returns 0. */
EXPORT(srok_open) int srok_open(const u8 *p, u32 n, int ctx)
{
	rp = p;
	rend = p + n;
	if (n < 48 || r32() != 0x574b5253 || r32() != 1)
		return -1;
	M.dim = (int)r32(); M.ffn = (int)r32(); M.layers = (int)r32(); M.heads = (int)r32();
	M.kv = (int)r32(); M.vocab = (int)r32(); M.ctx = (int)r32();
	M.eps = rf32(); M.theta = rf32();
	if (M.dim <= 0 || M.dim > 4096 || M.dim % G || M.ffn <= 0 || M.ffn > 4096 || M.ffn % G || M.layers <= 0 ||
	    M.layers > 64 || M.heads <= 0 || M.kv <= 0 || M.heads % M.kv || M.dim % M.heads || M.vocab <= 0 || M.vocab > 65536)
		return -1;
	if (ctx > M.ctx) ctx = M.ctx;
	if (ctx > MAX_CTX) ctx = MAX_CTX;
	M.ctx = ctx;
	M.hd = M.dim / M.heads;
	table = get(65536);
	tmpa = get((size_t)M.vocab * M.dim / G * 4);
	tmpb = get((size_t)M.vocab * M.dim / G * 4);
	X = get(M.dim * 4); H1 = get(M.dim * 4); Q = get(M.dim * 4); KQ = get(M.dim * 4); VQ = get(M.dim * 4);
	O = get(M.dim * 4); A = get(M.ffn * 4); B = get(M.ffn * 4); S = get(ctx * 4); LOG = get(M.vocab * 4);
	size_t kv = (size_t)M.layers * ctx * M.kv * M.hd * 4;
	M.K = get(kv); M.V = get(kv);
	M.cosv = get((size_t)ctx * M.hd / 2 * 4);
	M.sinv = get((size_t)ctx * M.hd / 2 * 4);
	if (!table || !tmpa || !tmpb || !LOG || !M.K || !M.V || !M.sinv)
		return -2;
	double lt = ln_(M.theta);
	for (int i = 0; i < M.hd / 2; i++) {
		double f = exp_(-lt * (2.0 * i / M.hd)), s, c;
		for (int t = 0; t < ctx; t++) {
			sincos_(t * f, &s, &c);
			M.cosv[t * M.hd / 2 + i] = (float)c;
			M.sinv[t * M.hd / 2 + i] = (float)s;
		}
	}
	M.ready = -1;
	return 0;
}

/* Unpacks one part of the weights. Returns how many parts are left, or < 0. */
EXPORT(srok_layer) int srok_layer(void)
{
	int l = M.ready, d = M.dim, k = M.kv * M.hd;

	if (l == -1) {
		if (rmat(&M.emb, M.vocab, d))
			return -1;
	} else {
		struct mat *m = M.m[l];

		if (rend - rp < d * 8 || !(M.an[l] = rvec(d)) || rmat(m, d, d) || rmat(m + 1, k, d) || rmat(m + 2, k, d) ||
		    rmat(m + 3, d, d) || rend - rp < d * 4 || !(M.fn[l] = rvec(d)) || rmat(m + 4, M.ffn, d) ||
		    rmat(m + 5, d, M.ffn) || rmat(m + 6, M.ffn, d))
			return -1;
		if (l == M.layers - 1 && (rend - rp != d * 4 || !(M.on = rvec(d))))
			return -1;
	}
	M.ready++;
	return M.layers - M.ready;
}

/* ---- the model -------------------------------------------------------- */

/* Round a vector to 8 bits, one scale for each group of 32. */
static void squeeze(const float *x, int n)
{
	for (int g = 0; g < n / G; g++, x += G) {
		float top = 0;
		int sum = 0;

		for (int i = 0; i < G; i++) {
			float a = x[i] < 0 ? -x[i] : x[i];
			if (a > top) top = a;
		}
		float s = top / 127, inv = top > 0 ? 127 / top : 0;
		for (int i = 0; i < G; i++) {
			float v = x[i] * inv;
			int q = (int)(v < 0 ? v - 0.5f : v + 0.5f);
			xq[g * G + i] = (int8_t)q;
			sum += q;
		}
		xs[g] = s;
		xz[g] = s * (float)sum;
	}
}

static float row(const struct mat *m, int r)
{
	const int8_t *w = m->w + (size_t)r * m->cols, *x = xq;
	const float *st = m->step + (size_t)r * m->groups, *of = m->off + (size_t)r * m->groups;
	int n = m->groups, g = 0;
	float a[4] = { 0, 0, 0, 0 };

#ifdef SROK_WASM
	v128_t acc = wasm_f32x4_splat(0);
#define PART(k) \
	v128_t w##k = wasm_v128_load(w + k * G), v##k = wasm_v128_load(x + k * G), \
	       y##k = wasm_v128_load(w + k * G + 16), z##k = wasm_v128_load(x + k * G + 16); \
	v128_t s##k = wasm_i32x4_extadd_pairwise_i16x8(wasm_i16x8_add( \
		wasm_i16x8_add(wasm_i16x8_extmul_low_i8x16(w##k, v##k), wasm_i16x8_extmul_high_i8x16(w##k, v##k)), \
		wasm_i16x8_add(wasm_i16x8_extmul_low_i8x16(y##k, z##k), wasm_i16x8_extmul_high_i8x16(y##k, z##k))))
	for (; g + 4 <= n; g += 4, w += 4 * G, x += 4 * G) {
		PART(0); PART(1); PART(2); PART(3);
		v128_t p = wasm_i32x4_add(wasm_i32x4_shuffle(s0, s1, 0, 4, 1, 5), wasm_i32x4_shuffle(s0, s1, 2, 6, 3, 7));
		v128_t q = wasm_i32x4_add(wasm_i32x4_shuffle(s2, s3, 0, 4, 1, 5), wasm_i32x4_shuffle(s2, s3, 2, 6, 3, 7));
		v128_t t = wasm_i32x4_add(wasm_i64x2_shuffle(p, q, 0, 2), wasm_i64x2_shuffle(p, q, 1, 3));
		v128_t f = wasm_f32x4_mul(wasm_f32x4_mul(wasm_f32x4_convert_i32x4(t), wasm_v128_load(st + g)), wasm_v128_load(xs + g));
		f = wasm_f32x4_add(f, wasm_f32x4_mul(wasm_v128_load(of + g), wasm_v128_load(xz + g)));
		acc = wasm_f32x4_add(acc, f);
	}
	wasm_v128_store(a, acc);
#endif
	for (; g < n; g++, w += G, x += G) {
		int s = 0;

		for (int i = 0; i < G; i++)
			s += w[i] * x[i];
		float f = (float)s * st[g] * xs[g];
		float o = of[g] * xz[g];
		a[g & 3] += f + o;
	}
	return (a[0] + a[1]) + (a[2] + a[3]);
}

static void mul(float *y, const struct mat *m, const float *x)
{
	squeeze(x, m->cols);
	for (int r = 0; r < m->rows; r++)
		y[r] = row(m, r);
}

static float dot(const float *a, const float *b, int n)
{
	float s[4] = { 0, 0, 0, 0 };

	for (int i = 0; i < n; i += 4)
		for (int j = 0; j < 4; j++)
			s[j] += a[i + j] * b[i + j];
	return (s[0] + s[1]) + (s[2] + s[3]);
}

static void norm(float *y, const float *x, const float *w, int n)
{
	double s = 0;

	for (int i = 0; i < n; i++)
		s += (double)x[i] * x[i];
	float r = (float)(1 / SQRT(s / n + M.eps));
	for (int i = 0; i < n; i++)
		y[i] = x[i] * r * w[i];
}

static void turn(float *v, const float *c, const float *s, int n)
{
	for (int i = 0; i < n / 2; i++) {
		float a = v[2 * i], b = v[2 * i + 1];
		v[2 * i] = a * c[i] - b * s[i];
		v[2 * i + 1] = a * s[i] + b * c[i];
	}
}

/* Reads one token at the next position. With want set it leaves the scores in LOG. */
EXPORT(srok_feed) int srok_feed(int tok, int want)
{
	int d = M.dim, e = M.hd, kd = M.kv * e, rep = M.heads / M.kv, t = M.pos;

	if (t >= M.ctx || tok < 0 || tok >= M.vocab)
		return -1;
	const int8_t *ew = M.emb.w + (size_t)tok * d;
	const float *es = M.emb.step + (size_t)tok * M.emb.groups;
	for (int i = 0; i < d; i++)
		X[i] = ew[i] * es[i / G];
	const float *c = M.cosv + t * e / 2, *s = M.sinv + t * e / 2;
	for (int l = 0; l < M.layers; l++) {
		struct mat *m = M.m[l];
		float *Kl = M.K + (size_t)l * M.ctx * kd, *Vl = M.V + (size_t)l * M.ctx * kd;

		norm(H1, X, M.an[l], d);
		squeeze(H1, d);
		for (int i = 0; i < d; i++) Q[i] = row(m, i);
		for (int i = 0; i < kd; i++) KQ[i] = row(m + 1, i);
		for (int i = 0; i < kd; i++) Vl[(size_t)t * kd + i] = row(m + 2, i);
		for (int h = 0; h < M.heads; h++) turn(Q + h * e, c, s, e);
		for (int h = 0; h < M.kv; h++) turn(KQ + h * e, c, s, e);
		for (int i = 0; i < kd; i++) Kl[(size_t)t * kd + i] = KQ[i];
		float inv = (float)(1 / SQRT((double)e));
		for (int h = 0; h < M.heads; h++) {
			const float *q = Q + h * e, *k = Kl + h / rep * e, *v = Vl + h / rep * e;
			float *o = O + h * e, top = -1e30f;
			double sum = 0;

			for (int p = 0; p <= t; p++) {
				S[p] = dot(q, k + (size_t)p * kd, e) * inv;
				if (S[p] > top) top = S[p];
			}
			for (int p = 0; p <= t; p++) {
				S[p] = S[p] - top < -30 ? 0 : (float)exp_(S[p] - top);
				sum += S[p];
			}
			for (int i = 0; i < e; i++) o[i] = 0;
			for (int p = 0; p <= t; p++) {
				if (S[p] == 0)
					continue;
				float a = (float)(S[p] / sum);
				const float *vp = v + (size_t)p * kd;
				for (int i = 0; i < e; i++) o[i] += a * vp[i];
			}
		}
		mul(H1, m + 3, O);
		for (int i = 0; i < d; i++) X[i] += H1[i];
		norm(H1, X, M.fn[l], d);
		squeeze(H1, d);
		for (int i = 0; i < M.ffn; i++) A[i] = row(m + 4, i);
		for (int i = 0; i < M.ffn; i++) B[i] = row(m + 6, i);
		for (int i = 0; i < M.ffn; i++) A[i] = (float)(A[i] / (1 + exp_(-(double)A[i]))) * B[i];
		mul(H1, m + 5, A);
		for (int i = 0; i < d; i++) X[i] += H1[i];
	}
	M.pos = t + 1;
	if (want) {
		norm(H1, X, M.on, d);
		mul(LOG, &M.emb, H1);
	}
	return M.pos;
}

/* Go back to an earlier position: what came before it stays read. */
EXPORT(srok_rewind) void srok_rewind(int pos) { if (pos >= 0 && pos <= M.pos) M.pos = pos; }
EXPORT(srok_pos) int srok_pos(void) { return M.pos; }
EXPORT(srok_ctx) int srok_ctx(void) { return M.ctx; }
EXPORT(srok_scores) float *srok_scores(void) { return LOG; }
EXPORT(srok_alloc) void *srok_alloc(u32 n) { return get(n); }

/* Picks the next token: repeat penalty over the tokens in recent[], top 40, top_p, mulberry32. */
static u32 seed_at = 42;
EXPORT(srok_seed) void srok_seed(u32 s) { seed_at = s; }
EXPORT(srok_pick) int srok_pick(double temp, double top_p, double penalty, const int *recent, int n)
{
	int id[40], k = 0;
	double p[40], sum = 0, cut, at = 0;

	for (int i = 0; i < n; i++) {
		int t = recent[i], j;
		for (j = 0; j < i && recent[j] != t; j++) ;
		if (j == i && t >= 0 && t < M.vocab)
			LOG[t] = (float)(LOG[t] > 0 ? LOG[t] / penalty : LOG[t] * penalty);
	}
	for (int t = 0; t < M.vocab; t++) {
		if (k == 40 && LOG[t] <= LOG[id[39]])
			continue;
		int j = k < 40 ? k++ : 39;
		for (; j > 0 && LOG[t] > LOG[id[j - 1]]; j--)
			id[j] = id[j - 1];
		id[j] = t;
	}
	if (temp <= 0)
		return id[0];
	for (int i = 0; i < k; i++)
		sum += p[i] = exp_((LOG[id[i]] - LOG[id[0]]) / temp);
	cut = sum * top_p;
	sum = 0;
	for (int i = 0; i < k; i++) {
		sum += p[i];
		if (sum >= cut) { k = i + 1; break; }
	}
	u32 t = seed_at += 0x6D2B79F5u;
	t = (t ^ t >> 15) * (t | 1);
	t ^= t + (t ^ t >> 7) * (t | 61);
	double u = (t ^ t >> 14) / 4294967296.0 * sum;
	for (int i = 0; i < k; i++)
		if ((at += p[i]) > u)
			return id[i];
	return id[k - 1];
}

/* ---- the tokenizer ---------------------------------------------------- */

static struct {
	int n, merges, byte[256];
	u32 *at;		/* where token i's bytes start; at[n] ends them */
	u8 *text, *special;
	u32 *key, *rank;	/* open hash: pair of tokens + 1 -> merge */
	u16 *res;
} T;
#define HS 131072u

static u32 slot(u32 a, u32 b) { u32 h = (a * 40503u ^ b * 2654435761u); return (h ^ h >> 15) & (HS - 1); }

EXPORT(srok_tokenizer) int srok_tokenizer(const u8 *p, u32 n)
{
	u32 i, size = 0;

	rp = p;
	rend = p + n;
	if (n < 16 || r32() != 0x544b5253 || r32() != 1)
		return -1;
	T.n = (int)r32();
	T.merges = (int)r32();
	if (T.n <= 0 || T.n > 65536 || T.merges < 0 || T.merges > 65536)
		return -1;
	T.at = get((T.n + 1) * 4);
	T.text = get(n);
	T.special = get(T.n);
	for (i = 0; i < 256; i++) T.byte[i] = -1;
	for (i = 0; i < (u32)T.n; i++) {
		if (rend - rp < 2 || rend - rp < 2 + rp[1])
			return -1;
		u32 sp = rp[0], len = rp[1];
		rp += 2;
		T.at[i] = size;
		T.special[i] = (u8)sp;
		for (u32 j = 0; j < len; j++) T.text[size++] = rp[j];
		if (len == 1 && !sp) T.byte[rp[0]] = (int)i;
		rp += len;
	}
	T.at[T.n] = size;
	if (rend - rp != T.merges * 6)
		return -1;
	T.key = get(HS * 4 * 2);
	T.rank = get(HS * 4);
	T.res = get(T.merges * 2 + 2);
	for (i = 0; i < (u32)T.merges; i++) {
		u32 a = r16(), b = r16(), h = slot(a, b);
		T.res[i] = (u16)r16();
		while (T.rank[h] && !(T.key[2 * h] == a && T.key[2 * h + 1] == b)) h = (h + 1) & (HS - 1);
		if (!T.rank[h]) { T.key[2 * h] = a; T.key[2 * h + 1] = b; T.rank[h] = i + 1; }
	}
	return T.n;
}

static u32 merge(u32 a, u32 b)
{
	u32 h = slot(a, b);

	for (; T.rank[h]; h = (h + 1) & (HS - 1))
		if (T.key[2 * h] == a && T.key[2 * h + 1] == b)
			return T.rank[h];
	return 0xffffffff;
}

static int in(const unsigned (*r)[2], int n, u32 c)
{
	int lo = 0, hi = n - 1;

	while (lo <= hi) {
		int m = (lo + hi) / 2;
		if (c < r[m][0]) hi = m - 1; else if (c > r[m][1]) lo = m + 1; else return 1;
	}
	return 0;
}

enum { LETTER, NUMBER, SPACE, OTHER, END };
static int kind(const u8 *p, const u8 *e, int *len)
{
	u32 c;

	if (p >= e) { *len = 0; return END; }
	c = *p;
	*len = 1;
	if (c >= 0xf0 && e - p > 3) { c = (c & 7) << 18 | (p[1] & 63) << 12 | (p[2] & 63) << 6 | (p[3] & 63); *len = 4; }
	else if (c >= 0xe0 && c < 0xf0 && e - p > 2) { c = (c & 15) << 12 | (p[1] & 63) << 6 | (p[2] & 63); *len = 3; }
	else if (c >= 0xc0 && c < 0xe0 && e - p > 1) { c = (c & 31) << 6 | (p[1] & 63); *len = 2; }
	if ((c >= 9 && c <= 13) || c == 32 || c == 0x85 || c == 0xa0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
	    c == 0x2028 || c == 0x2029 || c == 0x202f || c == 0x205f || c == 0x3000)
		return SPACE;
	if (in(UL, sizeof UL / sizeof *UL, c)) return LETTER;
	if (in(UN, sizeof UN / sizeof *UN, c)) return NUMBER;
	return OTHER;
}

/* One word of the text: a number is cut from what is around it, one digit a word. */
static const u8 *word(const u8 *p, const u8 *e)
{
	static const char *tail[] = { "'s", "'t", "'re", "'ve", "'m", "'ll", "'d" };
	const u8 *q;
	int n, k, j;

	if (*p == '\'')
		for (int i = 0; i < 7; i++) {
			for (j = 0; tail[i][j] && p + j < e && p[j] == (u8)tail[i][j]; j++) ;
			if (!tail[i][j]) return p + j;
		}
	k = kind(p, e, &n);
	if (k == NUMBER) return p + n;
	q = p;
	if (*p == ' ') {
		int k2 = kind(p + 1, e, &n);
		if (k2 == LETTER || k2 == OTHER) { q = p + 1; k = k2; }
	}
	if (k != SPACE) {
		while (kind(q, e, &n) == k) q += n;
		return q;
	}
	const u8 *last = p;
	while ((k = kind(q, e, &n)) == SPACE) { last = q; q += n; }
	return k == END || k == NUMBER || last == p ? q : last;	/* the last space goes with the next word */
}

/* Text to tokens. The marks <|im_start|> and so on count as marks only with marks set. */
EXPORT(srok_encode) int srok_encode(const u8 *p, u32 len, int *out, int cap, int marks)
{
	const u8 *e = p + len;
	int n = 0;

	while (p < e) {
		const u8 *stop = e;
		if (marks) {
			int hit = -1;
			for (const u8 *s = p; s < e && hit < 0; s++) {
				if (*s != '<') continue;
				for (int t = 0; t < T.n && t < 64; t++) {
					u32 l = T.at[t + 1] - T.at[t], j;
					if (!T.special[t] || (size_t)(e - s) < l) continue;
					for (j = 0; j < l && T.text[T.at[t] + j] == s[j]; j++) ;
					if (j == l) { hit = t; stop = s; break; }
				}
			}
			if (hit >= 0 && stop == p) {
				if (n >= cap) return -1;
				out[n++] = hit;
				p += T.at[hit + 1] - T.at[hit];
				continue;
			}
		}
		while (p < stop) {
			const u8 *q = word(p, stop);
			int from = n;
			if (n + (q - p) > cap) return -1;
			for (; p < q; p++) if (T.byte[*p] >= 0) out[n++] = T.byte[*p];
			for (;;) {
				u32 best = 0xffffffff;
				int at = 0;
				for (int i = from; i + 1 < n; i++) {
					u32 r = merge(out[i], out[i + 1]);
					if (r < best) { best = r; at = i; }
				}
				if (best == 0xffffffff) break;
				out[at] = T.res[best - 1];
				n--;
				for (int i = at + 1; i < n; i++) out[i] = out[i + 1];
			}
		}
	}
	return n;
}

EXPORT(srok_text) const u8 *srok_text(int t) { return T.text + T.at[t]; }
EXPORT(srok_text_len) int srok_text_len(int t) { return t < 0 || t >= T.n || T.special[t] ? 0 : (int)(T.at[t + 1] - T.at[t]); }
EXPORT(srok_special) int srok_special(int t) { return t >= 0 && t < T.n && T.special[t]; }

#ifndef SROK_WASM
/* ---- the command line ------------------------------------------------- */

static u8 *slurp(const char *f, u32 *n)
{
	FILE *h = fopen(f, "rb");
	if (!h) { perror(f); exit(1); }
	fseek(h, 0, SEEK_END);
	*n = (u32)ftell(h);
	rewind(h);
	u8 *b = malloc(*n + 1);
	if (!b || fread(b, 1, *n, h) != *n) { fprintf(stderr, "cannot read %s\n", f); exit(1); }
	fclose(h);
	return b;
}

int main(int ac, char **av)
{
	static const char *sys = "<|im_start|>system\nYou are a helpful AI assistant named SROK<|im_end|>\n";
	static char buf[16384];
	static int ids[MAX_CTX], rec[64];
	u32 n;
	int left, k, steps = 160, raw = 0, show = 0;
	double temp = 0.3;

	if (ac < 4) {
		fprintf(stderr, "usage: srok model.srkw tokenizer.srkt \"question\" [-t temp] [-n tokens] [-s seed] [-r raw prompt] [-i print ids]\n");
		return 2;
	}
	for (int i = 4; i < ac; i++) {
		if (!strcmp(av[i], "-r")) raw = 1;
		else if (!strcmp(av[i], "-i")) show = 1;
		else if (i + 1 < ac && !strcmp(av[i], "-t")) temp = atof(av[++i]);
		else if (i + 1 < ac && !strcmp(av[i], "-n")) steps = atoi(av[++i]);
		else if (i + 1 < ac && !strcmp(av[i], "-s")) srok_seed((u32)strtoul(av[++i], 0, 10));
	}
	u8 *m = slurp(av[1], &n);
	if (srok_open(m, n, 1024)) { fprintf(stderr, "not a SRKW file\n"); return 1; }
	while ((left = srok_layer()) > 0) ;
	if (left < 0) { fprintf(stderr, "the weights are damaged\n"); return 1; }
	free(m);
	u8 *t = slurp(av[2], &n);
	if (srok_tokenizer(t, n) < 0) { fprintf(stderr, "not a SRKT file\n"); return 1; }
	if (raw) snprintf(buf, sizeof buf, "%s", av[3]);
	else snprintf(buf, sizeof buf, "%s<|im_start|>user\n%s<|im_end|>\n<|im_start|>assistant\n", sys, av[3]);
	k = srok_encode((u8 *)buf, (u32)strlen(buf), ids, MAX_CTX, 1);
	if (k < 1 || k >= M.ctx) { fprintf(stderr, "the question is too long\n"); return 1; }
	if (show) { for (int i = 0; i < k; i++) printf("%d ", ids[i]); printf("| "); }
	for (int i = 0; i < k; i++) srok_feed(ids[i], i == k - 1);
	for (int i = 0; i < steps; i++) {
		int id = srok_pick(temp, 0.9, 1.1, rec, i < 64 ? i : 64);
		if (srok_special(id)) break;
		rec[i % 64] = id;
		if (show) printf("%d ", id); else fwrite(srok_text(id), 1, srok_text_len(id), stdout);
		fflush(stdout);
		if (srok_feed(id, 1) < 0) break;
	}
	putchar('\n');
	return 0;
}
#endif
