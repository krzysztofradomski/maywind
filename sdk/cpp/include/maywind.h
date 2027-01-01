/* Maywind for C: game analytics, remote config and A/B tests, for a Maywind server you run yourself.
 *
 * The Rust SDK behind a C ABI (sdk/cpp/src/lib.rs), linked as the static library libmaywind_c. It is a port of the
 * TypeScript SDK and is held to sdk/contract.json by the Rust tests. C++ games use maywind.hpp instead.
 *
 * Strings go in as NUL-terminated UTF-8 and need only last for the call; pass NULL where a parameter says "or NULL".
 * Strings come out through a buffer you pass: the function returns the bytes it needs with the NUL, and writes them
 * only when `cap` is large enough. An optional number is a pointer to it, or NULL. Every call returns at once (a
 * background thread sends) except maywind_flush, maywind_wait_ready and maywind_shutdown. Calls before maywind_init do
 * nothing. Thread-safe.
 *
 * The platform is the OS it was built for; the runtime is "app". A native game says when it goes to the background
 * (maywind_pause, maywind_resume) and when it quits (maywind_shutdown).
 */
#ifndef MAYWIND_H
#define MAYWIND_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum maywind_progress { MAYWIND_START = 0, MAYWIND_COMPLETE = 1, MAYWIND_FAIL = 2 };
enum maywind_ad_action { MAYWIND_AD_SHOW = 0, MAYWIND_AD_CLICK = 1, MAYWIND_AD_REWARD = 2, MAYWIND_AD_FAIL = 3 };
enum maywind_severity { MAYWIND_INFO = 0, MAYWIND_WARNING = 1, MAYWIND_ERROR = 2, MAYWIND_CRITICAL = 3 };

/* Owned event fields. Setters copy strings and replace a value with the same name; NULL handles do nothing.
 * Do not mutate or free a handle while another thread uses it. Events copy fields during the call, so the
 * handle can be reused or freed immediately afterwards. NULL on any event means no fields.
 * Up to 16 names (the event name rule), with string, finite number or boolean values; invalid events are dropped. */
typedef struct maywind_fields maywind_fields;
maywind_fields *maywind_fields_new(void);
void maywind_fields_str(maywind_fields *fields, const char *name, const char *value);
void maywind_fields_num(maywind_fields *fields, const char *name, double value);
void maywind_fields_bool(maywind_fields *fields, const char *name, bool value);
void maywind_fields_free(maywind_fields *fields);

/* Starts the SDK: a session, the remote config download and the sending thread. Runs once; later calls do nothing.
 * endpoint: your Maywind, required. data_dir: where the queue, install id and cached config are kept, or NULL for the
 * OS's app-data folder (required on Android: the app's files directory).
 * Returns 0 when started, 1 when key or version is missing, 2 when data_dir is needed, 3 when it can't be made and 4
 * when endpoint is missing. */
int maywind_init(const char *key, const char *version, const char *endpoint, const char *data_dir);

/* For a build with a new key: names one of the game's earlier keys. Call it before maywind_init, once per key, newest
 * first. The first of their folders found becomes the new key's, unless it has its own already, so players keep their
 * install id and opt-out. Not used with a data_dir. */
void maywind_add_previous_key(const char *key);

/* Waits until the first remote config download has finished or failed, at most timeout_ms. Returns whether it did. */
bool maywind_wait_ready(uint64_t timeout_ms);

/* Progress through a stage or level. value: a score or seconds taken, or NULL. */
void maywind_progress(const char *stage, int status /* enum maywind_progress */, const double *value, const maywind_fields *fields);
/* A custom event: letters, digits and _ . : / -, up to 64 characters. value or NULL. */
void maywind_design(const char *name, const double *value, const maywind_fields *fields);
/* A real-money purchase: amount in whole units (1.99), currency an ISO code ("USD"), place or NULL. */
void maywind_purchase(const char *item, double amount, const char *currency, const char *place, const maywind_fields *fields);
/* In-game currency given to the player; from: where, or NULL. */
void maywind_earn(const char *currency, double amount, const char *from, const maywind_fields *fields);
/* In-game currency the player spent; on: what, or NULL. */
void maywind_spend(const char *currency, double amount, const char *on, const maywind_fields *fields);
/* An ad event. network or NULL; revenue in your main currency, or NULL. */
void maywind_ad(const char *placement, int action /* enum maywind_ad_action */, const char *network, const double *revenue, const maywind_fields *fields);
/* An error, cut to 300 characters, written to disk at once. Optional stack detail (NULL for none) follows fields. */
void maywind_error(const char *message, int severity /* enum maywind_severity */, const maywind_fields *fields, const char *detail);
/* Installs once: reports Rust panics with a backtrace, then calls the previous hook. Not C++ exceptions or native crashes. */
void maywind_capture_panics(void);

/* A remote config value of one type, into *out. False (and *out untouched) when the key isn't set or is another type. */
bool maywind_config_double(const char *key, double *out);
bool maywind_config_int(const char *key, int64_t *out);
bool maywind_config_bool(const char *key, bool *out);
/* A remote config string: the bytes it needs with its NUL, or 0 when the key isn't set or isn't a string. */
size_t maywind_config_string(const char *key, char *out, size_t cap);
/* Runs f(user) whenever config values arrive or change, on the SDK's thread. Returns an id to stop it with. */
uint64_t maywind_on_config(void (*f)(void *user), void *user);
void maywind_config_listener_stop(uint64_t id);
/* The A/B variant this install is in: the bytes it needs with its NUL, or 0 when the experiment isn't running. */
size_t maywind_variant(const char *experiment, char *out, size_t cap);

/* Sends queued events now and waits for the replies. Failed sends stay queued. */
void maywind_flush(void);
/* true: stop sending and drop queued events, remembered across launches. false: start again. */
void maywind_opt_out(bool off);
bool maywind_is_opted_out(void);
/* This install's id, sent with every batch: show it where a player can copy it, so they can ask you to erase what this
 * install sent. The bytes it needs with its NUL (33), or 0 before maywind_init. The same while opted out. */
size_t maywind_install_id(char *out, size_t cap);

/* The game went to the background or lost focus: ends the session, reports frame rate, sends. */
void maywind_pause(void);
/* The game is back. After more than 5 minutes away, a new session starts and the remote config is downloaded again. */
void maywind_resume(void);
/* The game can be played (menu shown, first level loaded): sends the milliseconds since maywind_init, once per
 * session. After a new session starts, the next call measures from that session's start. */
void maywind_playable(void);
/* Resident memory in megabytes, from the game's own measurement. The SDK also samples it every 60 seconds where it
 * can read it (Linux and Android) while a session is active. */
void maywind_memory(double mb);
/* Turns that 60-second sampling on (the default) or off. Call it before maywind_init: a call after it has no effect.
 * Call maywind_memory yourself occasionally (for example per level), not every frame. */
void maywind_set_auto_memory(bool on);
/* Once per frame, optional: frame rate and the share of slow frames on the Performance dashboard. */
void maywind_frame(void);
/* Before the game exits: ends the session and sends, waiting at most 2 seconds. The rest goes at the next launch. */
void maywind_shutdown(void);

#ifdef __cplusplus
}
#endif

#endif /* MAYWIND_H */
