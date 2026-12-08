cmake_minimum_required(VERSION 3.21)
project(MeetingWindowDisplayWindows LANGUAGES CXX)

if(NOT WIN32 OR NOT MSVC)
  message(FATAL_ERROR "MeetingWindowDisplayWindows requires the Windows MSVC toolchain")
endif()

add_executable(MeetingWindowDisplayWindows MeetingWindowDisplayWindows.cpp)
target_compile_features(MeetingWindowDisplayWindows PRIVATE cxx_std_17)
target_compile_definitions(MeetingWindowDisplayWindows PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX _WIN32_WINNT=0x0A00)
target_compile_options(MeetingWindowDisplayWindows PRIVATE /W4)
target_link_libraries(MeetingWindowDisplayWindows PRIVATE user32)
set_property(TARGET MeetingWindowDisplayWindows PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
