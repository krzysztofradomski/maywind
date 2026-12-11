/* maywind.h is plain C: this file compiles and links as C, calling a few functions of each kind. */
#include <stdio.h>

#include "maywind.h"

int main(void) {
	maywind_fields *fields = maywind_fields_new();
	maywind_fields_str(fields, "hero", "mage");
	maywind_fields_num(fields, "lvl", 3);
	maywind_fields_bool(fields, "boss", true);
	double score = 980;
	char variant[64];
	maywind_progress("level-1", MAYWIND_COMPLETE, &score, fields);
	maywind_design("shop:open", NULL, fields);
	maywind_purchase("pack", 1, "USD", NULL, fields);
	maywind_earn("coins", 1, NULL, fields);
	maywind_spend("coins", 1, NULL, fields);
	maywind_ad("end", MAYWIND_AD_SHOW, NULL, NULL, fields);
	maywind_set_auto_memory(true);
	maywind_add_previous_key("pk_before");
	maywind_playable();
	maywind_memory(1.5);
	maywind_capture_panics();
	maywind_capture_panics();
	maywind_error("oops", MAYWIND_ERROR, fields, "at spawn\n\tat boss");
	maywind_error("no detail", MAYWIND_ERROR, NULL, NULL);
	maywind_fields_free(fields);
	maywind_fields_free(NULL);
	printf("%d %zu\n", maywind_init("", "1", NULL, NULL), maywind_variant("x", variant, sizeof variant));
	char install[64];
	printf("%zu\n", maywind_install_id(install, sizeof install));
	return 0;
}
