## Enabling the plugin adds the autoload "Maywind"; disabling it takes it away.
@tool
extends EditorPlugin


func _enable_plugin() -> void:
	add_autoload_singleton("Maywind", "res://addons/maywind/maywind.gd")


func _disable_plugin() -> void:
	remove_autoload_singleton("Maywind")
