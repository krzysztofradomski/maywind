# Maywind for C and C++: the target maywind::maywind gives the headers in include/ and the static library
# libmaywind_c. Two ways to get the library:
#   - from a release archive: -DMAYWIND_LIBRARY=/path/to/libmaywind_c.a (or maywind_c.lib)
#   - from source, which needs cargo: leave MAYWIND_LIBRARY empty and this file builds it.
# In a game: add_subdirectory(path/to/sdk/cpp) then target_link_libraries(game PRIVATE maywind::maywind).
cmake_minimum_required(VERSION 3.21) # 3.21: a MAYWIND_LIBRARY set before add_subdirectory survives the cache line
# One macOS version for the Rust objects and the C++ link, so the linker has nothing to warn about.
set(CMAKE_OSX_DEPLOYMENT_TARGET 11.0 CACHE STRING "The oldest macOS to run on")
project(maywind LANGUAGES C CXX)

option(MAYWIND_TESTS "Build the binding tests and the smoke program" OFF)
set(MAYWIND_LIBRARY "" CACHE FILEPATH "A prebuilt libmaywind_c from a release; empty: build it with cargo")

add_library(maywind INTERFACE)
add_library(maywind::maywind ALIAS maywind)
target_include_directories(maywind INTERFACE ${CMAKE_CURRENT_SOURCE_DIR}/include)

if(NOT MAYWIND_LIBRARY)
  find_program(CARGO cargo REQUIRED)
  set(MAYWIND_LIBRARY
      ${CMAKE_CURRENT_BINARY_DIR}/cargo/release/${CMAKE_STATIC_LIBRARY_PREFIX}maywind_c${CMAKE_STATIC_LIBRARY_SUFFIX})
  add_custom_command(
    OUTPUT ${MAYWIND_LIBRARY}
    COMMAND ${CMAKE_COMMAND} -E env MACOSX_DEPLOYMENT_TARGET=${CMAKE_OSX_DEPLOYMENT_TARGET} ${CARGO} build --release --manifest-path ${CMAKE_CURRENT_SOURCE_DIR}/Cargo.toml --target-dir
            ${CMAKE_CURRENT_BINARY_DIR}/cargo
    DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/lib.rs ${CMAKE_CURRENT_SOURCE_DIR}/../rust/src/lib.rs
    USES_TERMINAL)
  add_custom_target(maywind_cargo DEPENDS ${MAYWIND_LIBRARY})
  add_dependencies(maywind maywind_cargo)
endif()

# What Rust's standard library and the HTTP stack need from the system (cargo rustc -- --print native-static-libs).
find_package(Threads REQUIRED)
if(WIN32)
  set(MAYWIND_SYSTEM_LIBS ws2_32 userenv ntdll bcrypt advapi32 kernel32 synchronization)
elseif(APPLE)
  set(MAYWIND_SYSTEM_LIBS iconv)
else()
  set(MAYWIND_SYSTEM_LIBS dl m)
endif()
target_link_libraries(maywind INTERFACE ${MAYWIND_LIBRARY} Threads::Threads ${MAYWIND_SYSTEM_LIBS})

if(MAYWIND_TESTS)
  enable_testing()
  add_executable(maywind_api tests/api.cpp)
  target_compile_features(maywind_api PRIVATE cxx_std_17)
  target_link_libraries(maywind_api PRIVATE maywind::maywind)
  add_test(NAME api COMMAND maywind_api)
  add_executable(maywind_c_header tests/c_header.c)
  target_link_libraries(maywind_c_header PRIVATE maywind::maywind)
  add_test(NAME c_header COMMAND maywind_c_header)
  add_executable(maywind_smoke examples/smoke.cpp)
  target_compile_features(maywind_smoke PRIVATE cxx_std_17)
  target_link_libraries(maywind_smoke PRIVATE maywind::maywind)
endif()
